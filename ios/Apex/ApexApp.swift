import ApexAuth
import ApexCore
import ApexFeatures
import ApexUI
import SwiftUI

@main
struct ApexApp: App {
    @State private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase

    init() {
        AppConfig.assertSafe()
        ApexFonts.register()
        // Must precede launch completion (BGTaskScheduler refuses later registrations).
        WriteQueueDriver.registerBackgroundTask()
        #if DEBUG
        FrameLog.startIfRequested()
        if CommandLine.arguments.contains("-apexMockClient") {
            _model = State(initialValue: AppModel(mock: MockEnvironment()))
            return
        }
        #endif
        let auth = AuthService(
            supabaseURL: AppConfig.supabaseURL,
            anonKey: AppConfig.supabaseAnonKey
        )
        _model = State(initialValue: AppModel(auth: auth))
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                // Toasts live in their own window above this one (ToastWindow.swift),
                // so they float over sheets and covers too.
                .background(ToastWindowAttacher())
                .environment(model)
                // At the window, not inside the tab view: sign-in and
                // set-password are presented outside it, and a tint applied
                // there left their carets and focus rings system blue (B5).
                .tint(ApexColor.accent)
                // Dark only (D-010) — belt and braces with UIUserInterfaceStyle,
                // which SwiftUI previews do not read.
                .preferredColorScheme(.dark)
                .onChange(of: scenePhase) { _, phase in model.scenePhase(phase) }
                // G8: ask the server whether this build is one it still
                // serves. Fails open, so a launch with no network is a launch.
                .task { await model.checkMinimumBuild() }
                // Universal links (`/auth/callback`, `/app/...`) and `apextraining://`
                // both arrive here (architecture.md §3).
                .onOpenURL { url in Task { await model.open(url) } }
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        // A build the server has retired gets this instead of the app, signed
        // in or not: the writes it would make are the reason it is blocked.
        if let message = model.updateRequired {
            UpdateRequiredView(message: message, appStore: AppConfig.appStoreURL)
                .preferredColorScheme(.dark)
        } else {
            signedInContent
        }
    }

    /// `-apexMockSignupToken <token>` (mock builds only): Create account skips
    /// the web check and submits this token, so the smoke reaches the answer.
    private var signUpPresetToken: String? {
        #if DEBUG
        if CommandLine.arguments.contains("-apexMockClient") {
            return MockEnvironment.argument("-apexMockSignupToken")
        }
        #endif
        return nil
    }

    /// `-apexMockSignupTokenDelay <ms>`: how long the preset token is held back.
    private var signUpPresetTokenDelay: Duration {
        #if DEBUG
        if let ms = MockEnvironment.argument("-apexMockSignupTokenDelay").flatMap(Int.init) {
            return .milliseconds(ms)
        }
        #endif
        return .milliseconds(300)
    }

    @ViewBuilder
    private var signedInContent: some View {
        switch model.state {
        case .restoring:
            // Never flash the sign-in screen at a user who is already signed in.
            ZStack {
                ApexColor.bgPrimary.ignoresSafeArea()
                ProgressView().tint(ApexColor.textMuted)
            }
        case .signedOut(let reason):
            SignInView(
                inviteContact: AppConfig.inviteContactURL,
                signUp: SignUpOptions(
                    checkURL: AppConfig.publicOrigin.appending(path: "signup-check"),
                    termsURL: AppConfig.publicOrigin.appending(path: "terms"),
                    privacyURL: AppConfig.publicOrigin.appending(path: "privacy"),
                    presetToken: signUpPresetToken,
                    presetTokenDelay: signUpPresetTokenDelay,
                    submit: { email, token, ageConfirmed in
                        await model.signUp(email: email, captchaToken: token, ageConfirmed: ageConfirmed)
                    }
                ),
                // Only when GoTrue reports passkeys on (R8, R9): off, the
                // screen is the one it was before passkeys.
                passkey: model.passkeysEnabled ? PasskeyOptions(signIn: { await model.signInWithPasskey() }) : nil,
                onSignIn: { email, password in
                    await model.signIn(email: email, password: password)
                },
                onForgotPassword: { email in
                    await model.sendPasswordReset(email: email)
                }
            )
            .task {
                if let reason { ToastBus.shared.post(reason, level: .failure) }
                model.replayParkedLink()
            }
            .task { await model.loadAuthSettings() }
        case .needsPassword(_, let email):
            SetPasswordView(
                email: email,
                needsTerms: model.needsTermsAcceptance,
                onSubmit: { password in
                    await model.setPassword(password, acceptTerms: model.needsTermsAcceptance)
                },
                onCancel: { model.cancelPasswordSetup() }
            )
        case .signedIn(let userID, let email):
            RootTabView(
                schedule: model.schedule, analytics: model.analytics, tracker: model.trackerServices, coach: model.coach,
                coachServices: model.coachServices, you: model.you, meals: model.meals, onboarding: model.onboarding,
                email: email, routes: model.routes
            ) {
                model.signOut()
            }
                // W16 MT: updated terms cover the tabs without unmounting them,
                // so a workout open in the tracker (a cover of its own, above
                // this) keeps its state and its queued sets; the screen meets
                // the user when the tracker closes. Hidden from VoiceOver too.
                .accessibilityHidden(model.termsUpdate != nil)
                .overlay {
                    if let status = model.termsUpdate {
                        TermsUpdateView(
                            status: status, email: email,
                            termsURL: AppConfig.publicOrigin.appendingPathComponent("terms"),
                            privacyURL: AppConfig.publicOrigin.appendingPathComponent("privacy"),
                            you: model.you,
                            onAccept: { await model.acceptUpdatedTerms() },
                            onSignOut: { model.signOut() }
                        )
                        .background(ApexColor.bgPrimary.ignoresSafeArea())
                        // VoiceOver stays on the screen; UIKit's tab bar ignores
                        // the SwiftUI hide above.
                        .accessibilityAddTraits(.isModal)
                        .preferredColorScheme(.dark)
                    }
                }
                .onAppear { model.ensureQueue(owner: userID, email: email) }
                .task { model.replayParkedLink() }
                // The first-run tour (W13): full screen, once per account. The
                // model reads its own verdict from the profile; a template
                // source or a dismissed flow never presents.
                .fullScreenCover(isPresented: Binding(
                    get: { model.onboarding?.showsWelcome ?? false },
                    set: { shown in if !shown { Task { await model.onboarding?.dismissWelcome() } } }
                )) {
                    if let onboarding = model.onboarding {
                        WelcomeFlowView(model: onboarding)
                            .preferredColorScheme(.dark)
                    }
                }
        }
    }
}

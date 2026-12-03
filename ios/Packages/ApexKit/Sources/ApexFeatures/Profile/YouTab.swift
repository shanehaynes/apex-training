import ApexCore
import ApexPersistence
import ApexUI
import SwiftUI
import UniformTypeIdentifiers

/// The You tab (D-012, W11): who you are, what the coach knows, what Apex is
/// connected to, what has been happening — the web's one long profile page
/// as grouped native sections (U24), each row pushing its own screen. Library,
/// Blocks and Meals join these sections in W10.
public struct YouTab: View {
    private let model: YouModel?
    private let routes: RouteBus?
    @State private var path: [YouRoute] = []

    /// `routes` is the deep-link bus this tab consumes `.library` from (W10):
    /// `/app/library/<id>` pushes the library and then the exercise.
    public init(model: YouModel?, routes: RouteBus? = nil) {
        self.model = model
        self.routes = routes
    }

    public var body: some View {
        NavigationStack(path: $path) {
            if let model {
                YouRootView(model: model, open: { route in path.append(route) })
            } else {
                EmptyState(eyebrow: "You", message: "Signing in…", symbol: ApexIcon.person.systemName)
                    .navigationTitle("You")
            }
        }
        .onChange(of: routes?.pending, initial: true) { _, _ in consumeRoute() }
        .onChange(of: routes?.pendingYou, initial: true) { _, _ in consumeYouRoute() }
        .onChange(of: model == nil) { _, _ in consumeYouRoute() }
    }

    private func consumeRoute() {
        guard let routes, model?.library != nil,
              let link = routes.take(where: { if case .library = $0 { true } else { false } }),
              case .library(let definitionId) = link else { return }
        path = [.library, .exercise(id: definitionId)]
    }

    /// W13: a settings screen the onboarding sent us to, once there is a model
    /// to show it over.
    private func consumeYouRoute() {
        guard let routes, model != nil, let route = routes.pendingYou else { return }
        routes.pendingYou = nil
        path = [route]
    }
}

public struct YouRootView: View {
    @Bindable private var model: YouModel
    /// Pushes onto the tab's stack from inside a pushed screen (the Library's
    /// create opens the new exercise); the stack's path is the tab's.
    private let open: ((YouRoute) -> Void)?
    @Environment(\.scenePhase) private var scenePhase
    /// "Rate sets by effort" (the web's `RpeTrackingToggle`): a device
    /// preference, so it needs no profile column.
    @AppStorage(TrackerModel.rpePreferenceKey) private var tracksRpe = false
    /// "Log sets by voice" (W17, D-059): the tracker's microphone, off until
    /// it earns its default. A device preference like RPE.
    @AppStorage(TrackerModel.voicePreferenceKey) private var logsByVoice = false
    /// The voice journal the tracker writes: shared and cleared from here.
    private let voiceJournal: any VoiceJournalStoring
    @State private var confirmingVoiceLogClear = false

    public init(model: YouModel, open: ((YouRoute) -> Void)? = nil, voiceJournal: any VoiceJournalStoring = FileVoiceJournalStore.standard) {
        self.model = model
        self.open = open
        self.voiceJournal = voiceJournal
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.xl) {
                header
                if let error = model.loadError, model.profile == nil {
                    loadFailed(error)
                } else {
                    sections
                }
            }
            .padding(Spacing.screen)
        }
        .background(ApexColor.bgPrimary)
        .navigationTitle("You")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(ApexColor.bgPrimary, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .navigationDestination(for: YouRoute.self) { route in destination(route) }
        .sheet(isPresented: $model.showKeySheet) {
            AnthropicKeyView(
                client: model.services.client, hasKey: model.profile?.hasAnthropicKey ?? false,
                last4: model.profile?.anthropicKeyLast4
            ) { _ in
                Task { await model.keyChanged() }
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
            .presentationBackground(ApexColor.bgSurface)
        }
        .task { await model.start() }
        // Health's permission is changed in Settings, not here: the row re-reads
        // it whenever the root shows or the app comes back.
        .onAppear { model.health?.refresh() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { model.health?.refresh() } }
        .refreshable { await model.refreshProfile() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("you.root")
    }

    private var header: some View {
        NavigationLink(value: YouRoute.avatar) {
            HStack(spacing: Spacing.lg) {
                AvatarImage(key: model.avatarKey, size: 64)
                    .overlay(Circle().strokeBorder(ApexColor.borderSubtle, lineWidth: 1))
                VStack(alignment: .leading, spacing: 2) {
                    Text(model.displayName)
                        .font(.apex(.display, size: TypeScale.xl, weight: .bold, relativeTo: .title2))
                        .tracking(-0.3)
                        .foregroundStyle(ApexColor.textPrimary)
                        .lineLimit(1)
                        .accessibilityIdentifier("you.name")
                    if let email = model.email {
                        Text(email)
                            .font(.apex(.mono, size: TypeScale.xs, relativeTo: .caption))
                            .foregroundStyle(ApexColor.textMuted)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
                Spacer(minLength: 0)
                if model.isLoading, model.profile == nil {
                    ProgressView().tint(ApexColor.textMuted)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("you.header")
    }

    private func loadFailed(_ message: String) -> some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            Text(message).apexBody().fixedSize(horizontal: false, vertical: true)
            ApexButton("Try again", kind: .secondary) { Task { await model.refreshProfile(initial: true) } }
            ApexButton("Sign out", kind: .secondary) { model.signOut() }
        }
    }

    @ViewBuilder
    private var sections: some View {
        SettingsSection("Account") {
            SettingsLink("Name", value: model.profile?.displayName?.nilIfBlank ?? "Add", to: YouRoute.name, identifier: "you.row.name")
            SettingsDivider()
            SettingsLink("Avatar", value: Avatars.avatar(for: model.avatarKey).label, to: YouRoute.avatar, identifier: "you.row.avatar")
            SettingsDivider()
            SettingsLink("Change password", to: YouRoute.password, identifier: "you.row.password")
            if let passkeys = model.services.passkeys, passkeys.isEnabled {
                SettingsDivider()
                SettingsLink("Passkeys", to: YouRoute.passkeys, identifier: "you.row.passkeys")
            }
        }

        // ux-review §3.8: the old grouping was the web's page list — three
        // daily-use rows beside two set-once ones. Blocks, Meals and the
        // Library are what a training week touches; the two libraries are one
        // screen with a segment, and heart-rate zones sit beside the watch
        // whose data they interpret.
        SettingsSection(
            "Training",
            footer: "Rating sets by effort adds an RPE field (1–10) to every set in the tracker. Logging by voice adds a microphone to the tracker: say “bench 225 for 5” and the set is logged — on this iPhone, nothing is uploaded. The voice log keeps the last 200 transcripts and what became of them, never audio; share it to help tune recognition. All remembered on this device."
        ) {
            if model.blocks != nil {
                SettingsLink("Training blocks", value: model.blocks?.current?.name, to: YouRoute.blocks, identifier: "you.row.blocks")
                SettingsDivider()
            }
            if model.meals != nil {
                SettingsLink("Meals", to: YouRoute.meals, identifier: "you.row.meals")
                SettingsDivider()
            }
            SettingsLink("Library", value: "Exercises · Workouts", to: YouRoute.library, identifier: "you.row.library")
            SettingsDivider()
            SettingsToggle("Rate sets by effort (RPE)", isOn: $tracksRpe, identifier: "you.toggle.rpe")
            SettingsDivider()
            SettingsToggle("Log sets by voice", isOn: $logsByVoice, identifier: "you.toggle.voice")
            SettingsDivider()
            ShareLink(item: VoiceLogExport(journal: voiceJournal), preview: SharePreview("Apex voice log")) {
                SettingsRow("Share voice log", showsChevron: false) {
                    ApexIcon.share.image.foregroundStyle(ApexColor.textMuted)
                }
            }
            .buttonStyle(SettingsRowButtonStyle())
            .accessibilityIdentifier("you.row.voice-log")
            SettingsDivider()
            SettingsButton("Clear voice log", tone: .destructive, showsChevron: false, identifier: "you.row.voice-clear") {
                confirmingVoiceLogClear = true
            }
            .confirmationDialog("Clear the voice log?", isPresented: $confirmingVoiceLogClear, titleVisibility: .visible) {
                Button("Clear voice log", role: .destructive) { voiceJournal.clear() }
                    .accessibilityIdentifier("you.row.voice-clear.confirm")
            } message: {
                Text("The last 200 transcripts and what became of them. Share it first if it is still useful.")
            }
        }

        SettingsSection("AI coach", footer: "The coach runs on your own Anthropic key — every chat, post-workout summary and monthly review is billed to it.") {
            SettingsLink("Goal & context", value: model.profile?.coachGoal?.nilIfBlank ?? "Not set", to: YouRoute.coachProfile, identifier: "you.row.coach")
            SettingsDivider()
            SettingsLink("Model", value: model.selectedModel?.label ?? model.profile?.coachModelLabel, to: YouRoute.coachModel, identifier: "you.row.model")
            SettingsDivider()
            SettingsButton("Anthropic key", value: model.keyStatusLabel, identifier: "you.row.key") {
                model.showKeySheet = true
            }
        }

        SettingsSection("Integrations") {
            if model.coros.isConfigured {
                SettingsLink("COROS", value: model.coros.statusLabel, to: YouRoute.coros, identifier: "you.row.coros")
                SettingsDivider()
            }
            if let health = model.health {
                SettingsLink("Apple Health", value: health.statusLabel, to: YouRoute.appleHealth, identifier: "you.row.health")
                SettingsDivider()
            }
            SettingsLink("Heart-rate zones", value: model.heartRateLabel, to: YouRoute.heartRate, identifier: "you.row.heartrate")
            SettingsDivider()
            SettingsLink("Calendar feed", to: YouRoute.calendarFeed, identifier: "you.row.feed")
            SettingsDivider()
            SettingsLink("AI connector", value: model.connector.statusLabel, to: YouRoute.connector, identifier: "you.row.connector")
        }

        SettingsSection("Data") {
            SettingsLink("Activity log", to: YouRoute.activity, identifier: "you.row.activity")
            SettingsDivider()
            SettingsLink("About", to: YouRoute.about, identifier: "you.row.about")
            SettingsDivider()
            ExportDataRow(model: model)
            SettingsDivider()
            SettingsLink("Delete account", tone: .destructive, to: YouRoute.deleteAccount, identifier: "you.row.delete")
        }

        ApexButton("Sign out", kind: .secondary) { model.signOut() }
            .accessibilityIdentifier("you.signout")
            .padding(.top, Spacing.sm)
    }

    @ViewBuilder
    private func destination(_ route: YouRoute) -> some View {
        switch route {
        case .name: DisplayNameView(model: model)
        case .avatar: AvatarPickerView(model: model)
        case .password: ChangePasswordView(model: model)
        case .passkeys:
            if let passkeys = model.services.passkeys {
                PasskeysView(model: passkeys)
            } else {
                EmptyState(eyebrow: "Passkeys", message: "Passkeys are not available here.", symbol: ApexIcon.key.systemName)
            }
        case .heartRate: HeartRateZonesView(model: model)
        // `.library` is the Library screen the regrouped row pushes; the two
        // library routes still exist and still land on their own screen, so a
        // deep link and the onboarding are unchanged.
        case .library: libraryScreen { library in LibraryHomeView(model: library, open: open) }
        case .exercise(let id): libraryScreen { ExerciseDetailView(model: $0, id: id) }
        case .workoutLibrary: libraryScreen { WorkoutLibraryView(model: $0).youScreen("Workout library") }
        case .blocks: blocksScreen { BlocksView(model: $0) }
        case .block(let id): blocksScreen { BlockDetailView(model: $0, id: id) }
        case .meals:
            if let meals = model.meals {
                MealsDayListView(model: meals)
            } else {
                EmptyState(eyebrow: "Meals", message: "Sign in to see your meals.", symbol: ApexIcon.utensils.systemName)
            }
        case .coachProfile: CoachProfileView(model: model)
        case .coachModel: CoachModelPickerView(model: model)
        case .coros: CorosView(model: model.coros)
        case .appleHealth:
            if let health = model.health {
                AppleHealthView(model: health)
            } else {
                EmptyState(eyebrow: "Apple Health", message: "Apple Health is not available here.", symbol: ApexIcon.heartPulse.systemName)
            }
        case .calendarFeed: CalendarFeedView(model: model)
        case .connector: ConnectorView(model: model.connector)
        case .connectorGuide: ConnectorGuideView(endpoint: model.connector.endpoint)
        case .activity: ActivityLogView(model: model.activity)
        case .deleteAccount: DeleteAccountView(model: model)
        case .about: AboutView(model: model)
        }
    }
}

extension YouRootView {
    /// The three Library screens share one model; without one (a build that
    /// wired no library) the route shows the empty state instead of crashing.
    @ViewBuilder
    fileprivate func libraryScreen<Screen: View>(@ViewBuilder _ screen: (LibraryModel) -> Screen) -> some View {
        if let library = model.library {
            screen(library)
        } else {
            EmptyState(eyebrow: "Library", message: "Sign in to see your library.", symbol: ApexIcon.dumbbell.systemName)
        }
    }
}

extension YouRootView {
    @ViewBuilder
    fileprivate func blocksScreen<Screen: View>(@ViewBuilder _ screen: (BlocksModel) -> Screen) -> some View {
        if let blocks = model.blocks {
            screen(blocks)
        } else {
            EmptyState(eyebrow: "Blocks", message: "Sign in to see your training blocks.", symbol: ApexIcon.layers.systemName)
        }
    }
}

extension View {
    /// The chrome every pushed You screen shares: house background, inline
    /// title, opaque bar.
    func youScreen(_ title: String) -> some View {
        background(ApexColor.bgPrimary)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(ApexColor.bgPrimary, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .tint(ApexColor.textPrimary)
    }
}

/// A muted paragraph under a screen's title — the web's `.profile-hint`.
struct Hint: View {
    private let text: String

    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(.apex(.display, size: TypeScale.sm, relativeTo: .callout))
            .foregroundStyle(ApexColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// An inline failure line under a form.
struct InlineError: View {
    private let text: String
    private let identifier: String

    init(_ text: String, identifier: String = "form.error") {
        self.text = text
        self.identifier = identifier
    }

    var body: some View {
        Text(text)
            .font(.apex(.display, size: TypeScale.sm, relativeTo: .callout))
            .foregroundStyle(ApexPalette.dangerText)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier(identifier)
    }
}

/// The voice journal as a JSON file for the share sheet, written when the
/// share starts — never audio, never anything but what the tracker logged.
struct VoiceLogExport: Transferable {
    let journal: any VoiceJournalStoring

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .json) { export in
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("apex-voice-log.json")
            try export.journal.load().exportJSON().write(to: url, options: .atomic)
            return SentTransferredFile(url)
        }
    }
}

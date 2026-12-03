import ApexActivity
import ApexAuth
import ApexCore
import ApexFeatures
import ApexHealth
import ApexPersistence
import ApexSpeech
import ApexUI
import Foundation
import GRDB
import Observation
import SwiftUI

/// Everything a screen reaches for, assembled once and put in the environment.
///
/// Two ways to build one: `init(auth:)` is the app; `init(mock:)` (DEBUG only)
/// is the fixture-fed instance the XCUITest smoke launches with
/// `-apexMockClient` — CI's unsigned build has no Keychain, so a real sign-in
/// can never persist there (ios/CLAUDE.md), and the screens still need proving.
@MainActor
@Observable
final class AppModel {
    let auth: AuthService?
    private(set) var client: ApexClient?
    private(set) var cache: (any CacheStore)?
    /// Whose rows `cache` reads and writes (#217). The store is built here,
    /// before the stored session has been restored; `ensureQueue` fills this
    /// in the moment it knows, and again on an account switch.
    private let cacheOwner: CacheOwner
    private(set) var schedule: ScheduleModel
    /// The Analytics tab's model (W9): tiles and results over the same cache.
    private(set) var analytics: AnalyticsModel
    /// The tracker's write queue and friends, built per signed-in user: the
    /// `tracker_ops` store is per owner so unsynced work never flushes under
    /// another account (architecture.md §7). Nil until `ensureQueue`.
    private(set) var trackerServices: TrackerServices?
    /// The Coach tab's model, built per signed-in user over a per-owner
    /// conversation store (D-025). Nil until `ensureQueue`.
    private(set) var coach: CoachModel?
    /// The builder's coach drawer builds its own session over these (W7).
    private(set) var coachServices: CoachServices?
    /// The You tab's model (W11), per signed-in user like the coach. Nil until
    /// `ensureQueue`.
    private(set) var you: YouModel?
    /// The meals model the Schedule and You tabs share (W10).
    private(set) var meals: MealsModel?
    /// First-run state (W13): the welcome flow and the Schedule tab's setup
    /// card, per signed-in user like the rest. Nil until `ensureQueue`.
    private(set) var onboarding: OnboardingModel?

    private let pool: DatabasePool?
    private var queueOwner: String?
    /// Non-nil while an owner change is tearing down: the account to build
    /// once it finishes (#199).
    private var switchingOwner: (owner: String, email: String?)?
    /// Filled at the end of `init(auth:)`: the token provider's expiry hook is
    /// built before `self` exists. Nil under the mock, which has no GoTrue.
    private let expiry: ExpiryHook?
    private var queueDriver: WriteQueueDriver?
    private let streams: (any ActivityStreamsReading)?
    private let hub: RealtimeHub?
    private let clock: any ApexClock
    private var mockState: AuthState = .signedOut(reason: nil)
    /// Non-nil once `/api/version` has said this build is below the floor it
    /// serves (G8): the root shows the blocking screen instead of the app. The
    /// read fails open, so nothing but a positive verdict ever sets it.
    private(set) var updateRequired: String?
    /// Kept for the update check, which is unauthenticated and so cannot go
    /// through `client` — a launch that is not signed in still needs an answer.
    private let transport: any HTTPTransport
    /// A link that arrived before the stored session was read; replayed once it is.
    private var parkedURL: URL?
    /// Non-auth links (`/app/...`) and the tab selection: the tabs consume from
    /// here (W12 `.tracker`; W7/W10 `.event`/`.library`).
    let routes = RouteBus()
    /// The Live Activity (W12), per signed-in user like the queue. Nil until
    /// `ensureQueue`; the mock runs on the real one too, so the simulator can
    /// prove the island without a backend — except under the XCUITest smoke.
    private var activity: LiveActivityController?
    /// Whether the set-password screen must also collect acceptance: the terms
    /// gate 403s every other read for an invitee who never accepted on the web.
    private(set) var needsTermsAcceptance = false
    /// Updated Terms or Privacy are published and the signed-in user has not
    /// accepted them (W16 MT): the root shows the re-acceptance screen in place
    /// of the tabs, because every gated request would 403 behind it. Nil
    /// otherwise — including offline, where nothing is known.
    private(set) var termsUpdate: TermsStatus?
    /// The one consumer of the client's notices.
    private var termsWatch: Task<Void, Never>?
    /// A check is in flight: a burst of 403s (every tab's first read) asks once.
    private var isCheckingTerms = false
    /// A 403 arrived while that check was out; it is answered when the check is back.
    private var gateMetMidCheck = false
    /// The device's IANA time zone, read fresh at each sync — a trip changes
    /// it while the app is alive. The cache reset makes a zone change made
    /// while the app was suspended visible here. A seam for the tests, which
    /// cannot move the simulator's zone.
    var deviceTimeZone: () -> String = {
        NSTimeZone.resetSystemTimeZone()
        return TimeZone.current.identifier
    }
    /// A time-zone write is out; a foreground and a sign-in landing together send one.
    private(set) var isSyncingTimezone = false
    /// The device zone this account's profile was last seen or made to hold.
    /// While the device still reports it, a foreground costs nothing — no
    /// profile read — and the app does not fight the web over spelling: Chrome
    /// writes a legacy alias ("Asia/Calcutta") where iOS says "Asia/Kolkata",
    /// and without this each would overwrite the other on every load.
    private var confirmedTimezone: String?
    /// The realtime hub ran out of rejoin attempts for some group (#223):
    /// what is on screen is only as fresh as the last refresh. Persistent on
    /// purpose — the toast announces it once, this stays until a join lands.
    private(set) var liveUpdatesUnavailable = false
    /// The one consumer of the hub's availability stream (#223).
    private var realtimeStatus: Task<Void, Never>?
    /// GoTrue reports passkeys on (`GET /auth/v1/settings`,
    /// docs/specs/google-passkey-signin R8). False until a read says so, and
    /// after any read that fails: the option never shows on a guess.
    private(set) var passkeysEnabled = false
    /// You → Account → Passkeys for the signed-in account. Nil until `ensureQueue`.
    private(set) var passkeys: PasskeysModel?
    #if DEBUG
    /// `-apexMockPasskeys`: the mock's in-memory passkeys. Nil otherwise.
    private var mockPasskeys: PasskeyBackend?
    /// What the mock's settings report; false under `-apexMockPasskeysSettingsOff`.
    private var mockPasskeysEnabled = false
    #endif
    /// R12: set-password's acceptance POST was refused for want of an 18+
    /// attestation. The terms screen that follows shows it from the start,
    /// instead of after a second Accept meets the same refusal.
    private(set) var termsRefusal: String?

    init(auth: AuthService) {
        self.auth = auth
        self.clock = SystemClock()
        auth.start()
        // The provider is built before `self` exists, so the expiry hook
        // reaches the model through a box filled at the end of this init.
        let expiry = ExpiryHook()
        self.expiry = expiry
        let tokens = SupabaseTokenProvider(auth: auth.auth) { [weak auth] in
            await MainActor.run { auth?.expire(reason: "Session expired. Sign in again.") }
            await expiry.fire()
        }
        let client = ApexClient(baseURL: AppConfig.apiBase, transport: URLSessionTransport(), tokens: tokens, clientTag: AppConfig.clientTag)
        let pool = Self.openDatabase()
        let cacheOwner = CacheOwner()
        self.cacheOwner = cacheOwner
        let cache: (any CacheStore)? = pool.map { GRDBCacheStore(pool: $0, owner: cacheOwner) }
        let streams = SupabaseActivityStreams(client: auth.supabase)
        let hub = RealtimeHub(client: auth.supabase)
        self.client = client
        // A second instance, not the client's: `URLSessionTransport` is a
        // stateless wrapper over `URLSession.shared`, so both are the one
        // session the app has.
        self.transport = URLSessionTransport()
        self.pool = pool
        self.cache = cache
        self.streams = streams
        self.hub = hub
        self.schedule = Self.makeSchedule(client: client, cache: cache, clock: SystemClock(), streams: streams, realtime: hub)
        self.analytics = Self.makeAnalytics(client: client, cache: cache, clock: SystemClock(), realtime: hub)
        // An expired session is the same owner, so their cached rows stay: they
        // still render the moment the session comes back. The presenters do not
        // stay — a stopped one never starts again (#199).
        expiry.run = { [weak self] in await self?.tearDown(purgeCache: false) }
        watchTerms(client)
    }

    #if DEBUG
    init(mock: MockEnvironment) {
        self.auth = nil
        self.clock = mock.clock
        self.expiry = nil
        let client = ApexClient(baseURL: AppConfig.apiBase, transport: mock.transport, tokens: mock.tokens)
        self.client = client
        self.pool = nil
        // No `clientTag` on the mock's client, deliberately: its transport is
        // in-process, so no server ever reads the header, and a fixture build
        // has no business announcing itself as one the gate could retire.
        self.transport = mock.transport
        self.cache = mock.cache
        // Unused: the mock's cache is a process-lifetime `MemoryCacheStore`.
        self.cacheOwner = CacheOwner()
        self.streams = mock.streams
        self.hub = nil
        self.schedule = Self.makeSchedule(client: client, cache: mock.cache, clock: mock.clock, streams: mock.streams, realtime: nil)
        self.analytics = Self.makeAnalytics(client: client, cache: mock.cache, clock: mock.clock, realtime: nil)
        self.mockPasskeys = mock.passkeys
        self.mockPasskeysEnabled = mock.passkeysEnabled
        watchTerms(client)
    }

    // Under MainActor default isolation the deinit would be synthesized as
    // *isolated*, which routes deallocation through swift_task_deinitOnExecutor
    // and aborts on the iOS 17/18 runtime when the object dies outside a task
    // (swiftlang/swift#87316, D-031). Nothing here needs the actor to die.
    nonisolated deinit {}
    #endif

    /// Called once the root knows who is signed in. Idempotent per owner. The
    /// queue outlives nothing: a new owner gets a new queue over their own rows.
    ///
    /// A *different* owner is a full teardown first (#199): the last account's
    /// models, realtime subscriptions and cached rows all go — awaited — before
    /// anything is built to read over them.
    func ensureQueue(owner: String, email: String?) {
        guard let client else { return }
        // `.onAppear` drives this and can fire again inside the teardown's
        // awaits, so the latest ask wins and is built when the teardown ends.
        if switchingOwner != nil {
            switchingOwner = (owner, email)
            return
        }
        guard queueOwner != owner else { return }
        if queueOwner != nil {
            switchingOwner = (owner, email)
            Task {
                await tearDown(purgeCache: true)
                let next = switchingOwner
                switchingOwner = nil
                if let next { ensureQueue(owner: next.owner, email: next.email) }
            }
            return
        }
        queueOwner = owner
        let store: any WriteQueueStore = pool.map { GRDBWriteQueueStore(pool: $0, owner: owner) } ?? MemoryWriteQueueStore()
        // Backoff runs on real time even under the mock: its TestClock would make
        // every retry instant, and the smoke wants to see the pending chip.
        let queue = WriteQueue(store: store, client: client, clock: SystemClock())
        // The read cache is per owner too (#217). Its store was built before
        // anyone was signed in and has read nothing since; this is where it
        // learns whose rows it is looking at.
        cacheOwner.set(owner)
        let cache = cache ?? MemoryCacheStore()
        // Now that the store knows whose rows it holds, prune what the cache
        // accumulated between runs (#221): tracker bootstraps are keyed by event
        // and date, the schedule prefetches two a day, and nothing reads
        // yesterday's again.
        Task { await Self.sweepStaleBootstraps(cache, now: SystemClock().now) }
        let publisher: any TrackerActivityPublishing
        if CommandLine.arguments.contains("-apexUITest") {
            publisher = NoActivityPublisher()
        } else {
            // A development-signed build gets sandbox APNs tokens, an archive
            // (TestFlight, the App Store) production ones; the server retries
            // the other host on a mismatch, so this is a hint, not a gate.
            #if DEBUG
            let apnsEnvironment = LiveActivityTokenRegistration.Environment.sandbox
            #else
            let apnsEnvironment = LiveActivityTokenRegistration.Environment.production
            #endif
            let controller = LiveActivityController(tokens: APITokenSink(client: client), environment: apnsEnvironment)
            activity = controller
            publisher = controller
            // Whatever the system kept alive across a kill: keep it if the
            // session is still open, end it otherwise (architecture.md §12).
            Task { await controller.adoptExisting { key in await Self.isSessionOpen(key, in: cache) } }
            // A workout finished anywhere else marks its occurrence complete;
            // the next schedule refresh (realtime, foreground) ends the card.
            schedule.onIndexRefreshed = { index in await controller.endFinished { index.isCompleted($0) } }
        }
        let health = Self.healthServices(owner: owner)
        let speech = Self.speechRecognizer()
        trackerServices = TrackerServices(
            client: client, cache: cache, queue: queue, clock: clock, activity: publisher, health: health.publisher, speech: speech,
            journal: FileVoiceJournalStore.standard
        )
        queueDriver?.stop()
        queueDriver = WriteQueueDriver(queue: queue)
        // The Library's and the Builder's offline creates wait in its library lane.
        schedule.attach(writeQueue: queue)
        Task { await queue.flush() }

        coach?.shutdown()
        let conversations: any ConversationStore = pool.map { GRDBConversationStore(pool: $0, owner: owner) } ?? MemoryConversationStore()
        let services = CoachServices(
            client: client, store: conversations, clock: clock,
            onMutationConfirmed: { [weak self] in
                // Realtime covers the events table; the completion a retro-log
                // writes is not subscribed (architecture.md §8), so refresh.
                Task { await self?.schedule.refresh(reason: .coachMutation) }
            }
        )
        coachServices = services
        coach = CoachModel(services: services)

        meals?.stop()
        let mealsModel = MealsModel(deps: MealsDependencies(
            client: client, cache: cache, clock: clock, realtime: hub,
            // The composer's saves wait in the queue's outbox lane (D-052).
            writeQueue: queue,
            // A write from either tab re-reads the schedule's own months so
            // the Day view follows at once, not on the realtime echo.
            onMealsChanged: { [weak self] in await self?.schedule.refreshMeals() }
        ))
        meals = mealsModel

        let passkeysModel = passkeyBackend().map { PasskeysModel(isEnabled: passkeysEnabled, backend: $0) }
        passkeys = passkeysModel

        you = YouModel(services: YouServices(
            client: client, publicOrigin: AppConfig.publicOrigin, email: email, clock: clock, versionLabel: AppConfig.versionLabel,
            changePassword: { [weak self] password in await self?.changePassword(password) },
            onProfileChanged: { [weak self] in
                Task {
                    await self?.coach?.refreshProfile()
                    // A saved key or goal ticks a setup row (W13).
                    await self?.onboarding?.refresh()
                }
            },
            onScheduleChanged: { [weak self] in Task { await self?.schedule.refresh(reason: .afterEdit) } },
            onAccountDeleted: { [weak self] in self?.accountDeleted() },
            signOut: { [weak self] in self?.signOut() },
            // W10: the Library reads the schedule's cached definitions and
            // templates (one read path, D-032) and hands its writes back to it.
            library: LibraryDependencies(
                client: client, cache: cache, clock: clock,
                definitions: { [weak self] in await self?.schedule.definitions() ?? [] },
                templates: { [weak self] in await self?.schedule.templates() ?? [] },
                refreshSchedule: { [weak self] in await self?.schedule.refresh(reason: .afterEdit) },
                archiveTemplate: { [weak self] id, archived in await self?.schedule.archiveTemplate(id: id, archived: archived) ?? false },
                createDefinition: { [weak self] name, category, isUnilateral in
                    await self?.schedule.createDefinition(name: name, category: category, isUnilateral: isUnilateral)
                }
            ),
            blocks: BlocksDependencies(client: client, cache: cache, clock: clock, realtime: hub),
            meals: mealsModel,
            health: health,
            passkeys: passkeysModel
        ))

        let onboardingModel = OnboardingModel(deps: OnboardingModel.Dependencies(
            client: client, routes: routes,
            // The provider status is the You tab's lazy read; the flow needs it
            // before the tab is ever opened, so ask for it here.
            corosConfigured: { [weak self] in
                guard let coros = self?.you?.coros else { return false }
                await coros.refreshStatus()
                return coros.isConfigured
            },
            onTemplateCopied: { [weak self] in await self?.schedule.refresh(reason: .afterEdit) },
            openKeySheet: { [weak self] in self?.you?.showKeySheet = true },
            publicOrigin: AppConfig.publicOrigin,
            clock: clock
        ))
        onboarding = onboardingModel
        Task { await onboardingModel.start() }
        observeRealtimeAvailability()
        // Off the launch path: an offline phone learns nothing and keeps working.
        Task {
            await checkTerms()
            await syncTimezone()
        }
        // A restored session never shows sign-in, so the Passkeys row asks here too.
        Task { await loadAuthSettings() }
    }

    /// Mirror the hub's join verdict into observable state (#223): once the
    /// bounded rejoin attempts run out, what is on screen is only as fresh as
    /// the last refresh. Started with the signed-in account — the hub joins
    /// nothing before there is one — and started once: the stream has a single
    /// consumer, and the hub outlives any one account. The toast says it once;
    /// `liveUpdatesUnavailable` is what a status line would render.
    private func observeRealtimeAvailability() {
        guard realtimeStatus == nil, let hub else { return }
        realtimeStatus = Task { [weak self] in
            for await availability in hub.availability {
                guard let self else { return }
                guard availability.isDegraded != self.liveUpdatesUnavailable else { continue }
                self.liveUpdatesUnavailable = availability.isDegraded
                if availability.isDegraded {
                    ToastBus.shared.post("Live updates unavailable — pull to refresh.", level: .failure)
                }
            }
        }
    }

    /// The account is gone server-side (`api/_lib/handlers/account.ts`), so the
    /// two per-owner stores on this device have to go with it (#220): queued
    /// `tracker_ops` would 404 forever — sign-out deliberately keeps them, since
    /// an ordinary session ends with work still worth flushing — and the coach
    /// history belongs to a user who no longer exists. Both are cleared, and
    /// *awaited*, before the sign-out: it drops `trackerServices` and
    /// `coachServices`, the only handles that still reach those rows.
    func accountDeleted() {
        Task { [weak self] in
            await self?.purgeDeviceData()
            self?.signOut()
        }
    }

    /// Conversations and queued writes for the signed-in owner. Both stores are
    /// owner-scoped, so another account's rows on the same device survive.
    private func purgeDeviceData() async {
        // First, so a stream in flight cannot append a message back into the
        // store just emptied. Sign-out calls it again; it is idempotent.
        coach?.shutdown()
        if let queue = trackerServices?.queue { await queue.purgeAll() }
        if let store = coachServices?.store { try? await store.deleteAll() }
    }

    /// The You tab's change-password: the same SDK call the set-password
    /// screen makes, on the live session. The mock has no GoTrue and accepts.
    private func changePassword(_ password: String) async -> String? {
        guard let auth else { return nil }
        do {
            try await auth.setPassword(password)
            return nil
        } catch {
            return Self.readable(error)
        }
    }

    var state: AuthState { auth?.state ?? mockState }

    func signIn(email: String, password: String) async -> String? {
        guard let auth else {
            mockState = .signedIn(userID: "ios-fixture-user", email: email)
            return nil
        }
        do {
            try await auth.signIn(email: email, password: password)
            return nil
        } catch {
            return Self.readable(error)
        }
    }

    /// Open sign-up (docs/specs/open-signup.md M3): nil when the server took
    /// the address and an invite is on its way, else the sentence to show.
    func signUp(email: String, captchaToken: String, ageConfirmed: Bool) async -> String? {
        await SignUp.submit(
            email: email, captchaToken: captchaToken, ageConfirmed: ageConfirmed,
            baseURL: AppConfig.apiBase, transport: transport
        )
    }

    // MARK: - Passkeys (docs/specs/google-passkey-signin M2)

    /// Reads GoTrue's public settings: on the sign-in screen and after a
    /// sign-in. Fails closed — offline, a 500, a body that does not parse all
    /// leave the option off. The mock answers from `-apexMockPasskeys`.
    func loadAuthSettings() async {
        let enabled: Bool
        if auth == nil {
            #if DEBUG
            enabled = mockPasskeysEnabled
            #else
            enabled = false
            #endif
        } else {
            enabled = await AuthSettings.fetch(
                supabaseURL: AppConfig.supabaseURL, anonKey: AppConfig.supabaseAnonKey, transport: transport
            ).passkeys
        }
        passkeysEnabled = enabled
        passkeys?.isEnabled = enabled
    }

    /// What the sign-in screen offers: the option only while the settings
    /// report passkeys on (R8, R9); nil leaves the screen as it was before.
    var passkeyOptions: PasskeyOptions? {
        passkeysEnabled ? PasskeyOptions(signIn: { [weak self] in await self?.signInWithPasskey() }) : nil
    }

    /// The sign-in screen's passkey button: nil on success or a cancel, else
    /// the sentence. A success emits SIGNED_IN, which moves `state` the way a
    /// password does — terms gate included.
    func signInWithPasskey() async -> String? {
        guard let auth else {
            #if DEBUG
            // The mock has no authenticator: its passkey is always accepted.
            if mockPasskeys != nil {
                mockState = .signedIn(userID: "ios-fixture-user", email: "agent@apex.local")
                return nil
            }
            #endif
            return PasskeyOutcome.message(for: .other, during: .signIn)
        }
        guard let anchor = AuthService.presentationAnchor() else {
            return PasskeyOutcome.message(for: .other, during: .signIn)
        }
        do {
            try await auth.signInWithPasskey(anchor: anchor)
            return nil
        } catch {
            return PasskeyOutcome.message(for: AuthService.passkeyFailure(error), during: .signIn)
        }
    }

    /// The live calls, or the mock's list; nil when neither exists.
    private func passkeyBackend() -> PasskeyBackend? {
        guard let auth else {
            #if DEBUG
            return mockPasskeys
            #else
            return nil
            #endif
        }
        return PasskeyBackend(
            list: { try await auth.listPasskeys() },
            add: {
                guard let anchor = AuthService.presentationAnchor() else { throw PasskeyFailure.other }
                return try await auth.registerPasskey(anchor: anchor)
            },
            rename: { id, name in try await auth.renamePasskey(id: id, name: name) },
            remove: { id in try await auth.deletePasskey(id: id) }
        )
    }

    func sendPasswordReset(email: String) async -> String? {
        guard !email.isEmpty else { return "Enter your email first." }
        guard let auth else { return nil }
        do {
            try await auth.sendPasswordReset(email: email)
            return nil
        } catch {
            return Self.readable(error)
        }
    }

    // MARK: - Links

    #if DEBUG
    /// The simulator hatch for the refusal below. `ios/CLAUDE.md`'s recipe mints
    /// a token pair off the local stack and hands it to the app with
    /// `simctl openurl` — exactly the shape #201 refuses — so a DEBUG build
    /// launched with `-apexAllowAuthLinkWhileSignedIn` takes one anyway, and the
    /// hand-off can be driven without signing out between accounts. Compiled out
    /// of Release, so TestFlight and the App Store never have it.
    private static let allowsAuthTokensWhileSignedIn =
        CommandLine.arguments.contains("-apexAllowAuthLinkWhileSignedIn")
    #else
    private static let allowsAuthTokensWhileSignedIn = false
    #endif

    /// `.onOpenURL`: universal links and `apextraining://` both land here.
    func open(_ url: URL) async {
        guard let link = DeepLink.parse(url) else { return }
        if case .restoring = state {
            parkedURL = url
            return
        }
        switch link {
        case .authCode, .authTokens, .authError:
            // Session fixation (#201). A token pair in a fragment *is* a whole
            // session, and anything can hand us one: a web page, a QR code,
            // another app. Adopting it while somebody is signed in swaps the
            // account behind their back — around `signOut()`, so the previous
            // account's cache is served to the new session and their workouts
            // land in the sender's account. Refuse on state, not origin: the
            // web hand-off (`src/lib/auth/landing.ts`, D-020) legitimately
            // builds `apextraining://auth#…` for invite acceptance, so
            // demanding the universal-link origin would break invites on a
            // phone. `.authCode` is PKCE and app-initiated; `.authError`
            // carries no session. Neither changes.
            if case .authTokens = link, case .signedIn = state, !Self.allowsAuthTokensWhileSignedIn {
                ToastBus.shared.post("Sign out first to use a sign-in link for another account.", level: .failure)
                return
            }
            let outcome: AuthLinkOutcome
            if let auth {
                outcome = await auth.handle(link, originalURL: url)
            } else {
                #if DEBUG
                outcome = openInMock(link)
                #else
                return
                #endif
            }
            switch outcome {
            case .signedIn:
                break
            case .needsPassword:
                // The mock decides this itself; asking its profile fixture
                // (terms current) would flip it back mid-render.
                if auth != nil { await loadTermsNeed() }
            case .failed(let message):
                // A spent link is a reason, not a sign-out: whoever is signed in
                // stays signed in, and the sign-in card gets the explanation.
                ToastBus.shared.post(message, level: .failure)
            }
        case .event, .library, .tracker:
            routes.open(link)
        case .connected, .connectError:
            // Normally the in-app browser delivers this to the COROS screen
            // itself (D-028); a plain deep link still lands on the same model.
            if let you {
                await you.coros.handleCallback(link)
            } else if case .connected(let provider) = link {
                ToastBus.shared.post("\(provider.capitalized) connected.", level: .success)
            } else {
                ToastBus.shared.post("The connection was not completed.", level: .failure)
            }
        }
    }

    /// Called by the root once `state` leaves `.restoring`.
    func replayParkedLink() {
        guard let url = parkedURL else { return }
        parkedURL = nil
        Task { await open(url) }
    }

    func setPassword(_ password: String, acceptTerms: Bool) async -> String? {
        if let auth {
            do {
                try await auth.setPassword(password)
            } catch {
                return Self.readable(error)
            }
        } else {
            mockState = .signedIn(userID: "ios-fixture-user", email: "agent@apex.local")
        }
        // After the password lands, not before (SetPasswordView.tsx): the
        // ledger stays free of rows for abandoned set-ups. Non-fatal — the
        // gate asks again on the next load — except that an 18+ refusal (R12)
        // is kept for the terms screen that gate puts up.
        if acceptTerms, let client {
            do {
                _ = try await client.data(for: .termsAcceptance)
            } catch let error as APIError {
                termsRefusal = TermsAcceptanceRefusal.message(for: error)
            } catch {}
        }
        needsTermsAcceptance = false
        return nil
    }

    func cancelPasswordSetup() {
        signOut()
    }

    /// GET /api/profile is exempt from the terms gate precisely so it can answer this.
    private func loadTermsNeed() async {
        guard let client, let data = try? await client.data(for: .profile),
              let profile = try? JSONDecoder().decode(ProfileResponse.self, from: data) else { return }
        needsTermsAcceptance = !profile.termsCurrent
    }

    /// The launch check (G8): has the server retired this build? Everything
    /// about the read fails open — offline, a 500, an unparseable body all
    /// leave the app running — so this only ever turns the screen ON.
    func checkMinimumBuild() async {
        updateRequired = await UpdateGate.check(
            build: AppConfig.buildNumber, baseURL: AppConfig.apiBase, transport: transport
        )
    }

    #if DEBUG
    /// The mock has no GoTrue: an invite/recovery fragment lands on set-password,
    /// anything else with tokens signs in, an error fragment shows the reason.
    private func openInMock(_ link: DeepLink) -> AuthLinkOutcome {
        switch link {
        case .authTokens(_, _, let type) where type?.needsPassword == true:
            mockState = .needsPassword(userID: "ios-fixture-user", email: "agent@apex.local")
            needsTermsAcceptance = true
            return .needsPassword
        case .authTokens, .authCode:
            mockState = .signedIn(userID: "ios-fixture-user", email: "agent@apex.local")
            return .signedIn
        case .authError(let error):
            return .failed(error.message)
        default:
            return .failed("Not a sign-in link.")
        }
    }
    #endif

    // MARK: - Terms re-acceptance (W16 MT)

    /// Any request can be the first to meet the gate once a new version is
    /// published; the client says so here, whichever screen sent it.
    private func watchTerms(_ client: ApexClient) {
        termsWatch = Task { [weak self] in
            for await notice in client.notices {
                guard notice == .termsAcceptanceRequired else { continue }
                await self?.termsGateMet()
            }
        }
    }

    /// A request met the gate. The read decides: a 403 can land *after* the
    /// user became current — set-password's acceptance POST racing the tabs'
    /// first reads, or a request in flight across Accept — and that must not
    /// put the screen back. Only a read that failed falls back to the 403's
    /// word for it. A 403 that meets a check already in flight (the sign-in
    /// one) is answered after it, not dropped: the pause it left may postdate
    /// that check's read.
    func termsGateMet() async {
        guard case .signedIn = state, termsUpdate == nil else { return }
        guard !isCheckingTerms else {
            gateMetMidCheck = true
            return
        }
        if await checkTerms() == nil, termsUpdate == nil {
            termsUpdate = TermsStatus(accepted: nil, current: false)
        }
    }

    /// `GET /api/terms-acceptance` is exempt from the gate, so it answers even
    /// for a blocked user. Fails quiet: offline is not a reason to block.
    /// Whether the terms are current, or nil when the read failed.
    ///
    /// A current read resumes a paused write queue: a write sent before the
    /// user became current — before Accept here, or on the web — can land its
    /// 403 after any resume, and nothing else is coming to lift that pause.
    @discardableResult
    func checkTerms() async -> Bool? {
        guard case .signedIn = state, let client else { return nil }
        isCheckingTerms = true
        let status = try? await client.send(.termsStatus, as: TermsStatus.self)
        isCheckingTerms = false
        if let status {
            termsUpdate = status.current ? nil : status
            // Only a paused queue: `resume()` also cuts the outbox's backoff short.
            if status.current, let queue = trackerServices?.queue, await queue.isPaused { await queue.resume() }
        }
        if gateMetMidCheck {
            gateMetMidCheck = false
            await termsGateMet()
        }
        return status?.current
    }

    /// Records the acceptance (the server owns which versions), then lets
    /// everything the gate held go: the paused write queue and the reads that
    /// came back 403 while the screen was up. An error message, or nil.
    func acceptUpdatedTerms() async -> String? {
        guard let client else { return "Not signed in." }
        do {
            let status = try await client.send(.termsAcceptance, as: TermsStatus.self)
            guard status.current else { return "The acceptance was not recorded. Try again." }
        } catch {
            // R12: an account with no 18+ attestation (one Google created on
            // the web) is told where to give it, not shown a raw code.
            if let apiError = error as? APIError, let sentence = TermsAcceptanceRefusal.message(for: apiError) {
                return sentence
            }
            return Self.readable(error)
        }
        termsUpdate = nil
        termsRefusal = nil
        ToastBus.shared.post("Thanks — you're all set.", level: .success)
        Task {
            await trackerServices?.queue.resume()
            await schedule.refresh(reason: .retry)
            await analytics.refresh(reason: .retry)
            await you?.refreshProfile()
            await syncTimezone()
        }
        return nil
    }

    // MARK: - Time zone (phase58)

    /// Writes the device's zone to `profiles.timezone` when it differs from the
    /// stored one, so the server's paths with no client to ask — MCP calls
    /// without `today`, the nightly reflection, the starter-plan copy — compute
    /// "today" where the athlete is. The web does the same on every load.
    ///
    /// Run after sign-in, on every foreground (a trip changes the zone) and
    /// after the terms are accepted. Quiet and fire-and-forget: offline, a 403
    /// behind the terms gate, or a 409 `column-missing` from a server that
    /// predates the column all mean "not now", and the next foreground asks
    /// again. Not the write queue: the value is recomputed every time, so a
    /// queued one could only ever be stale.
    func syncTimezone() async {
        guard case .signedIn = state, let client, termsUpdate == nil, !isSyncingTimezone else { return }
        let device = deviceTimeZone()
        guard device != confirmedTimezone else { return }
        isSyncingTimezone = true
        defer { isSyncingTimezone = false }
        guard let profile = try? await client.send(.profile, as: ProfileResponse.self), profile.termsCurrent else { return }
        guard let zone = profile.timezoneToSend(device: device) else {
            confirmedTimezone = device
            return
        }
        if (try? await client.send(.setTimezone(zone), as: ProfileUpdateResponse.self)) != nil {
            confirmedTimezone = zone
        }
    }

    func signOut() {
        Task {
            // Another account may sign in next; nothing cached belongs to it.
            await tearDown(purgeCache: true)
            if let auth { await auth.signOut() } else { mockState = .signedOut(reason: nil) }
        }
    }

    /// Everything built for the signed-in account, unbuilt in order.
    ///
    /// The purge is *awaited* before `schedule` and `analytics` are replaced: a
    /// presenter built over the cache while the purge was still in flight would
    /// read — and write back — the outgoing owner's rows (#199). They are
    /// replaced rather than stopped because `start()` latches on `started`,
    /// which `stop()` never clears, so a surviving instance never loads again.
    ///
    /// `purgeCache: false` is the session-expiry path: the owner has not
    /// changed, so the cached rows are still theirs and still render.
    func tearDown(purgeCache: Bool) async {
        schedule.stop()
        analytics.stop()
        // The queue's rows stay (per owner); the instance goes with the session.
        queueDriver?.stop()
        queueDriver = nil
        trackerServices = nil
        schedule.attach(writeQueue: nil)
        // Nothing in the island belongs to the next account.
        if let activity { await activity.endAll() }
        coach?.shutdown()
        coach = nil
        coachServices = nil
        you?.shutdown()
        you = nil
        passkeys = nil
        meals?.stop()
        meals = nil
        onboarding = nil
        termsUpdate = nil
        termsRefusal = nil
        gateMetMidCheck = false
        // The next account's profile holds whatever it holds.
        confirmedTimezone = nil
        queueOwner = nil
        await hub?.reset()
        if purgeCache {
            for kind in CacheKind.allCases { try? await cache?.purge(kind: kind) }
        }
        guard let client else { return }
        schedule = Self.makeSchedule(client: client, cache: cache, clock: clock, streams: streams, realtime: hub)
        schedule.attach(writeQueue: trackerServices?.queue)
        analytics = Self.makeAnalytics(client: client, cache: cache, clock: clock, realtime: hub)
    }

    /// Realtime lives only while the scene is active (architecture.md §8); the
    /// foreground refresh covers whatever happened in between.
    func scenePhase(_ phase: ScenePhase) {
        guard case .signedIn = state else { return }
        switch phase {
        case .active:
            queueDriver?.sceneBecameActive()
            Task {
                await hub?.resume()
                await schedule.refresh(reason: .foreground)
                await analytics.refresh(reason: .foreground)
                await syncTimezone()
            }
        case .background:
            // The write queue's visibilitychange analog (architecture.md §7).
            queueDriver?.sceneEnteredBackground()
            Task { await hub?.suspend() }
        default:
            break
        }
    }

    /// The cached bootstrap is the only record of a session an app kill left
    /// behind: started and not finished means the island should keep counting.
    /// No cache entry means a cancel purged it — or it was never ours.
    private static func isSessionOpen(_ key: SessionKey, in cache: any CacheStore) async -> Bool {
        guard let entry = try? await cache.read(
                kind: .trackerBootstrap, key: ScheduleCacheKey.trackerBootstrap(eventId: key.eventId, eventDate: key.eventDate)
              ),
              let bootstrap = try? JSONDecoder().decode(TrackerBootstrap.self, from: entry.json),
              let session = bootstrap.session else { return false }
        return session.startedAt != nil && session.finishedAt == nil
    }

    /// Apple Health for this account (W16): HealthKit in the app; the fake
    /// under the XCUITest smoke and `-apexMockHealth`, whose unsigned build has
    /// no HealthKit entitlement and whose simulator has no Health data.
    private static func healthServices(owner: String) -> HealthServices {
        #if DEBUG
        let args = CommandLine.arguments
        if args.contains("-apexUITest") || args.contains("-apexMockHealth") {
            return MockEnvironment.health(owner: owner)
        }
        #endif
        return HealthServices(store: HKHealthStoreAdapter(), preferences: HealthPreferences(owner: owner))
    }

    /// Speech for the tracker's microphone (W17): Apple's on-device recognizer
    /// on a phone; the fake under the XCUITest smoke and `-apexMockSpeech`, and
    /// on any simulator — Apple's own Speech sample does not run there — unless
    /// `-apexRealSpeech` asks for the real one. Nothing here touches the audio
    /// session: that happens on a mic tap, never at launch.
    private static func speechRecognizer() -> any SpeechRecognizing {
        #if DEBUG
        let args = CommandLine.arguments
        if args.contains("-apexUITest") || args.contains("-apexMockSpeech") {
            return MockEnvironment.speech()
        }
        #endif
        #if targetEnvironment(simulator)
        if !CommandLine.arguments.contains("-apexRealSpeech") {
            return FakeSpeechRecognizer()
        }
        #endif
        return SFSpeechRecognizerAdapter()
    }

    /// Tracker bootstraps are keyed by event *and* date: the schedule prefetches
    /// two a day and nothing ever reads yesterday's again. Sweep them at launch
    /// rather than letting the SQLite file grow for the life of the install.
    static func sweepStaleBootstraps(_ cache: any CacheStore, now: Date) async {
        try? await cache.purge(
            kind: .trackerBootstrap,
            fetchedBefore: now.addingTimeInterval(-CachePolicy.trackerBootstrapRetention)
        )
    }

    private static func makeSchedule(
        client: ApexClient, cache: (any CacheStore)?, clock: any ApexClock,
        streams: (any ActivityStreamsReading)?, realtime: (any RealtimeChanges)?
    ) -> ScheduleModel {
        ScheduleModel(deps: ScheduleDependencies(
            client: client,
            cache: cache ?? MemoryCacheStore(),
            clock: clock,
            streams: streams,
            realtime: realtime
        ))
    }

    private static func makeAnalytics(
        client: ApexClient, cache: (any CacheStore)?, clock: any ApexClock, realtime: (any RealtimeChanges)?
    ) -> AnalyticsModel {
        AnalyticsModel(deps: AnalyticsDependencies(client: client, cache: cache ?? MemoryCacheStore(), clock: clock, realtime: realtime))
    }

    /// A database that will not open is not fatal: the app still works online
    /// (the cache and the write queue fall back to memory), and refusing to
    /// launch over it would be worse than losing offline reads.
    private static func openDatabase() -> DatabasePool? {
        do {
            // The stale-bootstrap sweep (#221) used to run here, at launch. Since
            // #270 every cache statement carries an owner and a store built before
            // the session is restored has none — so a sweep here purged nothing.
            // It runs once the owner is known instead (`ensureQueue(owner:email:)`).
            return try ApexDatabase.makePool()
        } catch {
            ToastBus.shared.post("Offline cache unavailable.", level: .failure)
            return nil
        }
    }

    private static func readable(_ error: Error) -> String {
        if let apiError = error as? APIError { return apiError.description }
        let message = error.localizedDescription
        // supabase-swift surfaces bad credentials as a 400 with this body.
        if message.lowercased().contains("invalid login credentials") {
            return "That email and password do not match."
        }
        return message
    }
}

/// The box `AppModel.init(auth:)` hands `SupabaseTokenProvider`: the provider is
/// built while the model is still initializing, so the expiry callback cannot
/// capture `self` at the point it is made (#199).
@MainActor
private final class ExpiryHook {
    var run: (@MainActor @Sendable () async -> Void)?

    /// Called from the provider's nonisolated closure.
    func fire() async {
        await run?()
    }

    // The token provider can be released on any thread; see AppModel's deinit
    // note (D-031) for why the synthesized one would abort there.
    nonisolated deinit {}
}

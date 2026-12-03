import ApexAuth
import ApexCore
import ApexFeatures
import AuthenticationServices
import XCTest
@testable import Apex

/// docs/specs/google-passkey-signin M2: the error classifier in front of
/// `PasskeyOutcome`, the Passkeys screen's model, and the app's switch.
final class PasskeyTests: XCTestCase {
    // MARK: - AuthService.passkeyFailure (R9)

    func testTheSheetsCancelIsSilent() {
        let failure = AuthService.passkeyFailure(ASAuthorizationError(.canceled))
        XCTAssertEqual(failure, .canceled)
        XCTAssertNil(PasskeyOutcome.message(for: failure, during: .signIn))
    }

    func testEveryOtherSheetErrorGetsASentence() {
        for code in [ASAuthorizationError.Code.failed, .invalidResponse, .notHandled, .unknown, .notInteractive] {
            let failure = AuthService.passkeyFailure(ASAuthorizationError(code))
            XCTAssertEqual(failure, .other, "\(code)")
            XCTAssertNotNil(PasskeyOutcome.message(for: failure, during: .signIn))
        }
    }

    func testAnExcludedCredentialMeansAlreadyRegistered() throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("iOS 18 code") }
        XCTAssertEqual(AuthService.passkeyFailure(ASAuthorizationError(.matchedExcludedCredential)), .alreadyRegistered)
    }

    func testNoNetworkAndUnknownErrors() {
        XCTAssertEqual(AuthService.passkeyFailure(URLError(.notConnectedToInternet)), .network)
        XCTAssertEqual(AuthService.passkeyFailure(PasskeyFailure.limitReached), .limitReached)
        XCTAssertEqual(AuthService.passkeyFailure(NSError(domain: "x", code: 1)), .other)
    }

    // MARK: - PasskeysModel (R10)

    @MainActor
    private func model(failing: PasskeyFailure? = nil) -> (PasskeysModel, MockPasskeys) {
        let store = MockPasskeys(clock: TestClock(now: Date(timeIntervalSince1970: 1_788_868_800)))
        var backend = store.backend
        if let failing {
            backend.add = { throw failing }
            backend.remove = { _ in throw failing }
        }
        return (PasskeysModel(isEnabled: true, backend: backend), store)
    }

    @MainActor
    func testListAddRenameRemove() async throws {
        let (model, _) = model()
        await model.load()
        XCTAssertTrue(model.hasLoaded)
        XCTAssertEqual(model.passkeys.map(\.displayName), ["iPhone"])

        await model.add()
        XCTAssertEqual(model.passkeys.count, 2)
        XCTAssertNil(model.problem)

        let added = try XCTUnwrap(model.passkeys.last)
        await model.rename(added, to: "  Mac  ")
        XCTAssertEqual(model.passkeys.last?.name, "Mac")
        await model.rename(added, to: "   ")
        XCTAssertEqual(model.passkeys.last?.name, "Mac", "a blank name is not sent")

        await model.remove(try XCTUnwrap(model.passkeys.first))
        XCTAssertEqual(model.passkeys.map(\.displayName), ["Mac"])
    }

    @MainActor
    func testFailuresShowTheirSentenceAndACancelShowsNothing() async {
        let (refused, _) = model(failing: .limitReached)
        await refused.load()
        await refused.add()
        XCTAssertEqual(refused.problem, PasskeyOutcome.message(for: .limitReached, during: .add))
        XCTAssertEqual(refused.passkeys.count, 1)

        let (canceled, _) = model(failing: .canceled)
        await canceled.load()
        await canceled.add()
        XCTAssertNil(canceled.problem)
        await canceled.remove(canceled.passkeys[0])
        XCTAssertNil(canceled.problem)
        XCTAssertEqual(canceled.passkeys.count, 1, "nothing is removed on a failure")
    }

    // MARK: - AppModel (R8, R11)

    @MainActor
    func testTheMockSwitchTurnsThePasskeyOptionOn() async {
        let on = AppModel(mock: MockEnvironment(passkeys: true))
        await on.loadAuthSettings()
        XCTAssertTrue(on.passkeysEnabled)
        let message = await on.signInWithPasskey()
        XCTAssertNil(message)
        XCTAssertEqual(on.state, .signedIn(userID: "ios-fixture-user", email: "agent@apex.local"))
        on.ensureQueue(owner: "ios-fixture-user", email: "agent@apex.local")
        XCTAssertNotNil(on.you?.services.passkeys)
        XCTAssertEqual(on.passkeys?.isEnabled, true)

        let off = AppModel(mock: MockEnvironment(passkeys: false))
        await off.loadAuthSettings()
        XCTAssertFalse(off.passkeysEnabled)
        off.ensureQueue(owner: "ios-fixture-user", email: "agent@apex.local")
        XCTAssertNil(off.you?.services.passkeys, "no backend, no row")
    }

    /// R8 with a backend present: the settings alone decide. Off, the sign-in
    /// screen gets no option and You → Account no row, though the list exists.
    @MainActor
    func testSettingsOffHidesBothEntriesThoughABackendExists() async {
        let off = AppModel(mock: MockEnvironment(passkeysSettingsOff: true))
        await off.loadAuthSettings()
        XCTAssertFalse(off.passkeysEnabled)
        XCTAssertNil(off.passkeyOptions, "no sign-in option")
        _ = await off.signIn(email: "agent@apex.local", password: "x")
        off.ensureQueue(owner: "ios-fixture-user", email: "agent@apex.local")
        await off.loadAuthSettings()
        XCTAssertNotNil(off.you?.services.passkeys, "the backend is there")
        XCTAssertNil(off.you?.services.visiblePasskeys, "but the row is not")

        let on = AppModel(mock: MockEnvironment(passkeys: true))
        await on.loadAuthSettings()
        XCTAssertNotNil(on.passkeyOptions)
        on.ensureQueue(owner: "ios-fixture-user", email: "agent@apex.local")
        XCTAssertNotNil(on.you?.services.visiblePasskeys)
    }

    // MARK: - The terms 18+ refusal (R12)

    /// Accept on the terms screen meets the server's 400
    /// `{"error":"age-confirmation-required"}` and returns R12's sentence.
    @MainActor
    func testTheTermsScreenNamesTheFixForAnAgeRefusal() async {
        let model = AppModel(mock: MockEnvironment(termsStale: true, termsAgeRequired: true))
        _ = await model.signIn(email: "agent@apex.local", password: "x")
        await model.checkTerms()
        XCTAssertNotNil(model.termsUpdate)
        let message = await model.acceptUpdatedTerms()
        XCTAssertEqual(message, TermsAcceptanceRefusal.ageConfirmationSentence)
        XCTAssertNotNil(model.termsUpdate, "the screen stays up")
    }

    /// Set-password's acceptance POST meets the same refusal: the password
    /// still lands, and the sentence is kept for the terms screen the gate
    /// puts up next, instead of being dropped.
    @MainActor
    func testSetPasswordKeepsAnAgeRefusalForTheTermsScreen() async {
        let model = AppModel(mock: MockEnvironment(termsStale: true, termsAgeRequired: true))
        let error = await model.setPassword("correct-horse-battery", acceptTerms: true)
        XCTAssertNil(error, "the password is set either way")
        XCTAssertEqual(model.state, .signedIn(userID: "ios-fixture-user", email: "agent@apex.local"))
        XCTAssertEqual(model.termsRefusal, TermsAcceptanceRefusal.ageConfirmationSentence)
        await model.checkTerms()
        XCTAssertNotNil(model.termsUpdate, "the gate still asks")

        let accepted = AppModel(mock: MockEnvironment(termsStale: true))
        _ = await accepted.setPassword("correct-horse-battery", acceptTerms: true)
        XCTAssertNil(accepted.termsRefusal, "an acceptance that lands leaves nothing to show")
    }
}

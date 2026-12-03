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
}

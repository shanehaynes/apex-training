import XCTest
@testable import ApexCore

/// docs/specs/google-passkey-signin R9: a cancelled passkey sheet is silent;
/// every other failure gets a sentence, and on sign-in that sentence points
/// at the password form.
final class PasskeyOutcomeTests: XCTestCase {
    private let actions: [PasskeyAction] = [.signIn, .list, .add, .rename, .remove]
    private let failures: [PasskeyFailure] = [.challengeExpired, .verificationFailed, .alreadyRegistered, .limitReached, .network, .other]

    func testCanceledIsSilentEverywhere() {
        for action in actions {
            XCTAssertNil(PasskeyOutcome.message(for: .canceled, during: action), "\(action)")
        }
    }

    func testEveryOtherFailureGetsASentence() {
        for action in actions {
            for failure in failures {
                let message = PasskeyOutcome.message(for: failure, during: action)
                XCTAssertNotNil(message, "\(failure) during \(action)")
                XCTAssertFalse(message?.isEmpty ?? true)
            }
        }
    }

    func testSignInFailuresPointAtThePassword() {
        for failure in failures {
            let message = PasskeyOutcome.message(for: failure, during: .signIn) ?? ""
            XCTAssertTrue(message.contains("password"), "\(failure): \(message)")
        }
    }

    func testAddNamesTheSpecificRefusals() {
        XCTAssertEqual(
            PasskeyOutcome.message(for: .alreadyRegistered, during: .add),
            "This device already has a passkey for your account."
        )
        XCTAssertEqual(
            PasskeyOutcome.message(for: .limitReached, during: .add),
            "Your account has the most passkeys it can hold. Remove one to add another."
        )
        XCTAssertEqual(PasskeyOutcome.message(for: .network, during: .remove), "You're offline — try again when connected.")
    }

    func testGoTrueCodesMapToFailures() {
        XCTAssertEqual(PasskeyFailure.from(errorCode: "webauthn_challenge_expired"), .challengeExpired)
        XCTAssertEqual(PasskeyFailure.from(errorCode: "webauthn_challenge_not_found"), .challengeExpired)
        XCTAssertEqual(PasskeyFailure.from(errorCode: "webauthn_verification_failed"), .verificationFailed)
        XCTAssertEqual(PasskeyFailure.from(errorCode: "webauthn_credential_exists"), .alreadyRegistered)
        XCTAssertEqual(PasskeyFailure.from(errorCode: "too_many_passkeys"), .limitReached)
        XCTAssertEqual(PasskeyFailure.from(errorCode: "unexpected_failure"), .other)
        XCTAssertEqual(PasskeyFailure.from(errorCode: nil), .other)
    }

    func testDisplayNameFallsBackWhenBlank() {
        let date = Date(timeIntervalSince1970: 0)
        XCTAssertEqual(Passkey(id: "a", name: "iPhone", createdAt: date, lastUsedAt: nil).displayName, "iPhone")
        XCTAssertEqual(Passkey(id: "a", name: "  ", createdAt: date, lastUsedAt: nil).displayName, "Passkey")
        XCTAssertEqual(Passkey(id: "a", name: nil, createdAt: date, lastUsedAt: nil).displayName, "Passkey")
    }
}

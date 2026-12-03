import XCTest
import Foundation
@testable import ApexCore

/// docs/specs/google-passkey-signin R12: the terms POST's 400
/// `age-confirmation-required` becomes a sentence that names the fix.
final class TermsAcceptanceRefusalTests: XCTestCase {
    func testAgeConfirmationRequiredNamesTheWeb() {
        let json = APIError.from(status: 400, body: Data(#"{"error":"age-confirmation-required"}"#.utf8), headers: [:])
        let bare = APIError.from(status: 400, body: Data("age-confirmation-required".utf8), headers: [:])
        for error in [json, bare] {
            let message = TermsAcceptanceRefusal.message(for: error)
            XCTAssertEqual(message, TermsAcceptanceRefusal.ageConfirmationSentence)
            XCTAssertTrue(message?.contains("apex-training.app") ?? false)
        }
    }

    func testOtherRefusalsAreLeftToTheCaller() {
        XCTAssertNil(TermsAcceptanceRefusal.message(for: .server(status: 400, message: "Invalid body")))
        XCTAssertNil(TermsAcceptanceRefusal.message(for: .server(status: 500, message: "age-confirmation-required")))
        XCTAssertNil(TermsAcceptanceRefusal.message(for: .server(status: 400, message: nil)))
        XCTAssertNil(TermsAcceptanceRefusal.message(for: .network("offline")))
        XCTAssertNil(TermsAcceptanceRefusal.message(for: .termsAcceptanceRequired))
    }
}

import XCTest
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import ApexCore

/// docs/specs/google-passkey-signin R8: the app reads GoTrue's public settings
/// and shows the passkey option only when they say so. Every failure is off.
final class AuthSettingsTests: XCTestCase {
    private func decode(_ json: String) throws -> AuthSettings {
        try JSONDecoder().decode(AuthSettings.self, from: Data(json.utf8))
    }

    func testPresentFieldsAreRead() throws {
        let settings = try decode(#"{"external":{"email":true,"google":true},"disable_signup":false,"passkeys_enabled":true}"#)
        XCTAssertEqual(settings, AuthSettings(passkeys: true, google: true, signupOpen: true))
    }

    func testPresentAndOffIsOff() throws {
        let settings = try decode(#"{"external":{"email":true,"google":false},"disable_signup":true,"passkeys_enabled":false}"#)
        XCTAssertEqual(settings, .off)
    }

    /// A GoTrue that predates passkeys, or a document trimmed to nothing, says
    /// nothing is on — sign-up included, because only an explicit `false`
    /// `disable_signup` opens it.
    func testAbsentFieldsAreOff() throws {
        XCTAssertEqual(try decode(#"{"external":{"email":true}}"#), .off)
        XCTAssertEqual(try decode("{}"), .off)
    }

    /// A field of the wrong type fails closed on its own, without hiding the
    /// fields that did parse.
    func testMalformedFieldsAreOff() throws {
        let settings = try decode(#"{"external":"google","disable_signup":"no","passkeys_enabled":"true"}"#)
        XCTAssertEqual(settings, .off)
        let mixed = try decode(#"{"external":{"google":1},"passkeys_enabled":true}"#)
        XCTAssertEqual(mixed, AuthSettings(passkeys: true, google: false, signupOpen: false))
    }

    func testMalformedBodyDoesNotDecode() {
        XCTAssertThrowsError(try decode("not json"))
        XCTAssertThrowsError(try decode("[]"))
    }

    // MARK: - fetch

    private final class Transport: HTTPTransport, @unchecked Sendable {
        let result: Result<HTTPResponse, Error>
        private(set) var request: URLRequest?
        init(_ result: Result<HTTPResponse, Error>) { self.result = result }
        func send(_ request: URLRequest) async throws -> HTTPResponse {
            self.request = request
            return try result.get()
        }
    }

    private let base = URL(string: "http://127.0.0.1:54321")!

    func testFetchReadsTheSettingsWithTheAnonKey() async throws {
        let transport = Transport(.success(HTTPResponse(status: 200, body: Data(#"{"passkeys_enabled":true}"#.utf8))))
        let settings = await AuthSettings.fetch(supabaseURL: base, anonKey: "anon", transport: transport)
        XCTAssertTrue(settings.passkeys)
        XCTAssertEqual(transport.request?.url?.absoluteString, "http://127.0.0.1:54321/auth/v1/settings")
        XCTAssertEqual(transport.request?.httpMethod, "GET")
        XCTAssertEqual(transport.request?.value(forHTTPHeaderField: "apikey"), "anon")
    }

    func testFetchFailuresAreOff() async {
        struct Offline: Error {}
        let cases: [Result<HTTPResponse, Error>] = [
            .failure(Offline()),
            .success(HTTPResponse(status: 500, body: Data(#"{"passkeys_enabled":true}"#.utf8))),
            .success(HTTPResponse(status: 401, body: Data(#"{"message":"Invalid API key"}"#.utf8))),
            .success(HTTPResponse(status: 200, body: Data("<html>".utf8))),
        ]
        for result in cases {
            let settings = await AuthSettings.fetch(supabaseURL: base, anonKey: "anon", transport: Transport(result))
            XCTAssertEqual(settings, .off, "\(result)")
        }
    }
}

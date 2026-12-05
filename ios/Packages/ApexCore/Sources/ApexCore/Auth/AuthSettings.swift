import Foundation
// URLRequest lives in FoundationNetworking on Linux, not Foundation.
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// What GoTrue says it has switched on (`GET /auth/v1/settings`, public, anon
/// key) — the same read the web's `src/lib/auth/settings.ts` makes
/// (docs/specs/google-passkey-signin R1, R8). A sign-in option appears only
/// when the server reports it on, so the dashboard toggle is the go-live and
/// a merge exposes nothing.
///
/// Everything fails closed: a field that is absent or not a boolean reads
/// off, and a read that fails returns `.off`. Email and password never depend
/// on it.
public struct AuthSettings: Decodable, Sendable, Equatable {
    /// `passkeys_enabled`.
    public let passkeys: Bool
    /// `external.google`. iOS shows no Google button (guideline 4.8, out of
    /// scope here); decoded so the shape matches the web's.
    public let google: Bool
    /// `disable_signup` is false.
    public let signupOpen: Bool

    public static let off = AuthSettings(passkeys: false, google: false, signupOpen: false)

    public init(passkeys: Bool, google: Bool, signupOpen: Bool) {
        self.passkeys = passkeys
        self.google = google
        self.signupOpen = signupOpen
    }

    private enum CodingKeys: String, CodingKey {
        case passkeys = "passkeys_enabled"
        case external
        case disableSignup = "disable_signup"
    }

    private enum ExternalKeys: String, CodingKey { case google }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        passkeys = (try? container.decodeIfPresent(Bool.self, forKey: .passkeys)) == true
        let external = try? container.nestedContainer(keyedBy: ExternalKeys.self, forKey: .external)
        google = (try? external?.decodeIfPresent(Bool.self, forKey: .google)) == true
        signupOpen = (try? container.decodeIfPresent(Bool.self, forKey: .disableSignup)) == false
    }

    /// `<supabaseURL>/auth/v1/settings` with the anon key, or `.off` on any
    /// failure: no network, a non-2xx answer, a body that is not a JSON object.
    public static func fetch(supabaseURL: URL, anonKey: String, transport: any HTTPTransport) async -> AuthSettings {
        var request = URLRequest(url: supabaseURL.appendingPathComponent("auth/v1/settings"))
        request.httpMethod = "GET"
        request.setValue(anonKey, forHTTPHeaderField: "apikey")
        guard let response = try? await transport.send(request),
              (200..<300).contains(response.status),
              let settings = try? JSONDecoder().decode(AuthSettings.self, from: response.body)
        else { return .off }
        return settings
    }
}

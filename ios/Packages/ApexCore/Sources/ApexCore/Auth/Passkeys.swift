import Foundation

/// One of the athlete's passkeys, as `GET /auth/v1/passkeys/` lists it
/// (docs/specs/google-passkey-signin R10). The SDK's own type is experimental
/// SPI and stays inside `ApexAuth`; this is what the screens see.
public struct Passkey: Identifiable, Equatable, Hashable, Sendable {
    public let id: String
    public let name: String?
    public let createdAt: Date
    public let lastUsedAt: Date?

    public init(id: String, name: String?, createdAt: Date, lastUsedAt: Date?) {
        self.id = id
        self.name = name
        self.createdAt = createdAt
        self.lastUsedAt = lastUsedAt
    }

    /// The name to show and to confirm a removal with: the athlete's own, or
    /// a plain stand-in when GoTrue stored none.
    public var displayName: String {
        let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? "Passkey" : trimmed
    }
}

/// What a passkey ceremony or call can end in, already classified.
/// `ApexAuth` turns the SDK's and AuthenticationServices' errors into one of
/// these, so the sentence each one gets is decided here, in a pure function.
public enum PasskeyFailure: Error, Equatable, Sendable {
    /// The athlete dismissed the system sheet. The sheet has already said
    /// everything there is to say, and iOS reports "no passkey on this
    /// device" the same way when the athlete closes the sheet, so Apex adds
    /// nothing (R9, the same rule as the web's `NotAllowedError`, R4).
    case canceled
    /// GoTrue no longer has the challenge (`webauthn_challenge_expired`,
    /// `webauthn_challenge_not_found`).
    case challengeExpired
    /// GoTrue refused the assertion or attestation (`webauthn_verification_failed`).
    case verificationFailed
    /// This authenticator already holds a passkey for the account
    /// (`webauthn_credential_exists`, or iOS 18's excluded-credential match).
    case alreadyRegistered
    /// `too_many_passkeys`.
    case limitReached
    case network
    case other

    /// GoTrue's `error_code`, mapped. Anything unrecognised is `.other`.
    public static func from(errorCode: String?) -> PasskeyFailure {
        switch errorCode {
        case "webauthn_challenge_expired", "webauthn_challenge_not_found": .challengeExpired
        case "webauthn_verification_failed": .verificationFailed
        case "webauthn_credential_exists": .alreadyRegistered
        case "too_many_passkeys": .limitReached
        default: .other
        }
    }
}

/// Which call failed, because the sentence names the way forward from there.
public enum PasskeyAction: Sendable {
    case signIn, list, add, rename, remove
}

public enum PasskeyOutcome {
    /// The sentence to show, or nil to show nothing (a cancel). Sign-in
    /// failures point at the password form, which is always on the same
    /// screen (R4, R9).
    public static func message(for failure: PasskeyFailure, during action: PasskeyAction) -> String? {
        if failure == .canceled { return nil }
        switch action {
        case .signIn:
            switch failure {
            case .challengeExpired: return "The passkey request timed out. Try again, or sign in with your password."
            case .verificationFailed: return "That passkey was not accepted. Sign in with your password instead."
            case .network: return "Could not reach Apex. Check your connection, or sign in with your password."
            default: return "Passkey sign-in did not work. Sign in with your password instead."
            }
        case .add:
            switch failure {
            case .alreadyRegistered: return "This device already has a passkey for your account."
            case .limitReached: return "Your account has the most passkeys it can hold. Remove one to add another."
            case .challengeExpired: return "The passkey request timed out. Try again."
            case .verificationFailed: return "The passkey could not be saved. Try again."
            case .network: return offline
            default: return "The passkey could not be added. Try again."
            }
        case .list:
            return failure == .network ? offline : "Your passkeys could not be loaded. Try again."
        case .rename:
            return failure == .network ? offline : "The passkey could not be renamed. Try again."
        case .remove:
            return failure == .network ? offline : "The passkey could not be removed. Try again."
        }
    }

    static let offline = "You're offline — try again when connected."
}

import Foundation

/// `POST /api/terms-acceptance` refusals the terms screen explains in words
/// (docs/specs/google-passkey-signin R12).
///
/// An account Google created on the web has no 18+ attestation until its
/// first acceptance there, and the server answers 400
/// `age-confirmation-required` until it does (R16). The app has no 18+ box on
/// its terms screen, so it names the fix instead of leaving a dead Accept.
public enum TermsAcceptanceRefusal {
    public static let ageConfirmationSentence =
        "Finish setting up your account at apex-training.app: sign in there and confirm you are 18 or older. Then come back here."

    /// The sentence for a refusal this screen knows, or nil for any other
    /// error (the caller's usual wording applies). The body is either
    /// `{ "error": "age-confirmation-required" }` or the bare code; both
    /// reach `APIError.server` as its message.
    public static func message(for error: APIError) -> String? {
        guard case .server(400, let message?) = error,
              message.contains("age-confirmation-required") else { return nil }
        return ageConfirmationSentence
    }
}

import ApexCore
import ApexFeatures
import ApexUI
import SnapshotTesting
import SwiftUI
import XCTest
@testable import Apex

/// Opt-in, not a CI gate (see ScheduleSnapshotTests for why):
///
///   TEST_RUNNER_APEX_SNAPSHOTS=1 xcodebuild ... -only-testing:ApexTests/PasskeySnapshotTests test
///
/// docs/specs/google-passkey-signin R9, R10. The sign-in screen without
/// passkeys is `ScheduleSnapshotTests.testSignInScreen`, unchanged.
final class PasskeySnapshotTests: XCTestCase {
    override func setUpWithError() throws {
        try XCTSkipUnless(
            ProcessInfo.processInfo.environment["APEX_SNAPSHOTS"] == "1",
            "set APEX_SNAPSHOTS=1 to run snapshot tests"
        )
    }

    /// The same device layout as `testSignInScreen`, with the option on.
    @MainActor
    func testSignInScreenWithPasskey() {
        ApexFonts.register()
        let view = SignInView(
            passkey: PasskeyOptions(signIn: { nil }),
            onSignIn: { _, _ in nil },
            onForgotPassword: { _ in nil }
        )
        assertSnapshot(of: view, as: .image(layout: .device(config: .iPhone13Pro)))
    }

    @MainActor
    func testPasskeysScreen() async {
        ApexFonts.register()
        let store = MockPasskeys(clock: TestClock(now: Date(timeIntervalSince1970: 1_788_868_800)))
        let model = PasskeysModel(isEnabled: true, backend: store.backend)
        await model.load()
        await model.add()
        let size = CGSize(width: 393, height: 852)
        let view = NavigationStack { PasskeysView(model: model) }
            .frame(width: size.width, height: size.height)
            .background(ApexColor.bgPrimary)
            .preferredColorScheme(.dark)
        assertSnapshot(of: view, as: .image(layout: .fixed(width: size.width, height: size.height)), named: "passkeys")
    }
}

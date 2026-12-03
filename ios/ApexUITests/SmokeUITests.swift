import XCTest

/// The launch-to-tabs smoke.
///
/// Two flavours. `-apexMockClient` runs the whole Schedule path against the
/// bundled fixtures with no backend and no Keychain — the path CI can take on an
/// unsigned build. The live flavour signs in against the local stack and skips
/// when none is reachable.
final class SmokeUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(mock: Bool) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest"]
        if mock { app.launchArguments += ["-apexMockClient"] }
        app.launch()
        return app
    }

    /// The "+" menu's first item (W10 made "+" a menu: Add workout / Add meal).
    private func tapAddWorkout(_ app: XCUIApplication) {
        let item = app.buttons["Add workout"]
        if item.waitForExistence(timeout: 3) { item.tap() }
    }

    private func signIn(_ app: XCUIApplication) {
        type("agent@apex.local", into: app.textFields["signin.email"])
        type("apex-agent-password", into: app.secureTextFields["signin.password"])
        app.buttons["signin.submit"].tap()
        dismissSavePassword(app)
    }

    /// A signed build carries the app's `webcredentials` entitlement, so iOS
    /// offers to save the password once the sign-in fields go away, and that
    /// sheet covers every tap after it. An unsigned build (CI) never gets the
    /// offer, so it skips the wait.
    private func dismissSavePassword(_ app: XCUIApplication) {
        guard Self.isSigned,
              app.textFields["signin.email"].waitForNonExistence(timeout: 10) else { return }
        let notNow = app.buttons["Not Now"]
        if notNow.waitForExistence(timeout: 5) { notNow.tap() }
    }

    /// The test bundle is signed exactly when the app under test is: one
    /// `xcodebuild` invocation signs both or neither.
    private static let isSigned = FileManager.default.fileExists(
        atPath: Bundle(for: SmokeUITests.self).bundleURL.appendingPathComponent("_CodeSignature").path
    )

    /// Today rides in the Day/Month toolbar menu (ux-review §3.2): four
    /// controls is the most the bar holds with the date still legible.
    private func tapToday(_ app: XCUIApplication) {
        app.buttons["schedule.period"].tap()
        let today = app.buttons["Today"]
        XCTAssertTrue(today.waitForExistence(timeout: 5), "Today is not in the period menu")
        today.tap()
    }

    /// Taps an event card and waits for its sheet.
    ///
    /// One tap. A starved CI runner does drop a synthesized one (#192), and
    /// this helper used to re-send it twice — which turned a flaky run into a
    /// passing one and left the flake rate unmeasured. CI now runs the suite
    /// with `-retry-tests-on-failure -test-iterations 2`, so a dropped tap
    /// fails the test, the test is re-run, and the .xcresult says it was.
    private func openEvent(_ app: XCUIApplication, card: String, file: StaticString = #filePath, line: UInt = #line) {
        let button = app.buttons["event.card.\(card)"]
        XCTAssertTrue(button.waitForExistence(timeout: 20), "missing card: \(card)", file: file, line: line)
        button.tap()
        let title = app.buttons["schedule.event.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 10), "the event sheet never opened for \(card)", file: file, line: line)
    }

    /// Scrolls `container` until `element` sits clear of `bar` — the button row a
    /// sheet keeps below its form with `safeAreaInset`.
    ///
    /// By frames, not `isHittable`: XCUITest computes a hit point for a row the
    /// bar covers — and for one scrolled off the bottom of the screen entirely —
    /// so `isHittable` answers true and the tap lands on the bar. That is how
    /// `editor.link.fx-c3` used to hit Cancel on the Pro Max and
    /// `meals.composer.fatsaturated` the trash on the 17e, each leaving the test
    /// on a screen it never meant to open.
    private func scrollClear(
        _ element: XCUIElement, of bar: XCUIElement, in container: XCUIElement,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        XCTAssertTrue(bar.waitForExistence(timeout: 10), "missing bar: \(bar)", file: file, line: line)
        for _ in 0..<6 {
            let frame = element.frame
            if !frame.isEmpty, frame.maxY + Self.barGap <= bar.frame.minY { return }
            container.swipeUp()
        }
        XCTFail("\(element) never scrolled clear of \(bar)", file: file, line: line)
    }

    /// The padding a sheet's action bar puts above its buttons (`Spacing.screen`).
    private static let barGap: CGFloat = 16

    /// Everything that is not Start Workout lives in the event sheet's bottom
    /// bar menu (ux-review §3.3), so a leg that wants one opens the menu first.
    /// The items keep the identifiers they had as buttons.
    private func openEventMenu(_ app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        let more = app.descendants(matching: .any)["schedule.event.more"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 10), "the event sheet has no actions menu", file: file, line: line)
        more.tap()
    }

    func testSignInScreenOffersAutoFillableFields() {
        let app = launch(mock: false)
        let email = app.textFields["signin.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 10))
        XCTAssertTrue(app.secureTextFields["signin.password"].exists)
        XCTAssertTrue(app.buttons["signin.submit"].exists)

        attach(app, name: "01-sign-in")
    }

    /// Open sign-up (docs/specs/open-signup.md M3), and App Store 5.1.1's way
    /// to an account: email, the terms and 18+ toggles (neither enough alone),
    /// then the human check opens as a sheet, which only Cancel closes.
    ///
    /// The check is the mock's preset token held back 8 s, so no web page (and
    /// no local server) is involved, and Cancel has a late token to stop.
    func testCreateAccountNeedsBothTogglesThenOpensTheCheck() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient",
                                "-apexMockSignupToken", "late-token", "-apexMockSignupTokenDelay", "8000"]
        app.launch()
        let mode = app.segmentedControls["signin.mode"]
        XCTAssertTrue(mode.waitForExistence(timeout: 10), "no Create account mode")
        mode.buttons["Create account"].tap()

        XCTAssertFalse(app.secureTextFields["signin.password"].exists, "the invite is where the password is chosen")
        let submit = app.buttons["signup.submit"]
        XCTAssertTrue(submit.waitForExistence(timeout: 5))
        XCTAssertFalse(submit.isEnabled)

        // An address the server refuses (a dot, but none after the @) never
        // opens the check, however many boxes are ticked.
        let email = app.textFields["signin.email"]
        email.tap()
        email.typeText("someone.else@example")
        let age = app.switches["signup.age"]
        XCTAssertEqual(age.value as? String, "0", "the 18+ toggle must never start on")
        flip(app.switches["signup.terms"])
        flip(age)
        XCTAssertFalse(submit.isEnabled, "an address the server refuses must not open the check")
        email.tap()
        email.typeText(".com")
        XCTAssertTrue(submit.isEnabled)
        attach(app, name: "01b-create-account")

        // Terms alone is not enough.
        flip(age)
        XCTAssertFalse(submit.isEnabled, "terms alone must not be enough")
        flip(age)
        XCTAssertTrue(submit.isEnabled)

        // Age alone is not enough either.
        flip(app.switches["signup.terms"])
        XCTAssertFalse(submit.isEnabled, "the 18+ toggle alone must not be enough")
        flip(app.switches["signup.terms"])
        XCTAssertTrue(submit.isEnabled)

        // Consent is per visit to the form: Sign in and back resets both.
        mode.buttons["Sign in"].tap()
        mode.buttons["Create account"].tap()
        XCTAssertEqual(app.switches["signup.terms"].value as? String, "0")
        XCTAssertEqual(app.switches["signup.age"].value as? String, "0")
        XCTAssertFalse(submit.isEnabled)
        flip(app.switches["signup.terms"])
        flip(app.switches["signup.age"])

        submit.tap()
        let check = app.navigationBars["Quick check"]
        XCTAssertTrue(check.waitForExistence(timeout: 10), "the human check did not open")

        // Cancel is the only way out: a swipe would leave no moment to stop a
        // token that lands mid-animation, so the sheet refuses it.
        check.swipeDown(velocity: .fast)
        XCTAssertFalse(check.waitForNonExistence(timeout: 2), "a swipe must not dismiss the check")
        check.buttons["Cancel"].tap()
        XCTAssertTrue(check.waitForNonExistence(timeout: 5))
        // The held-back token lands after Cancel; the mock would accept it, so
        // a notice here means the latch let it through.
        XCTAssertFalse(app.staticTexts["signup.notice"].waitForExistence(timeout: 10), "Cancel must send nothing")
        XCTAssertFalse(app.staticTexts["signup.problem"].exists)
    }

    /// The form's way through to the server's answer, on the mock's
    /// `-apexMockSignupToken` (the check sheet hands that token over instead of
    /// loading the page). The mock refuses what the server refuses — no JSON
    /// body, no boolean 18+ attestation, no token — so the notice is proof of
    /// what the app sent; after it, consent starts over.
    func testCreateAccountReachesTheServersAnswer() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockSignupToken", "mock-token"]
        app.launch()
        let mode = app.segmentedControls["signin.mode"]
        XCTAssertTrue(mode.waitForExistence(timeout: 10))
        mode.buttons["Create account"].tap()

        let email = app.textFields["signin.email"]
        email.tap()
        email.typeText("someone@example.com")
        flip(app.switches["signup.terms"])
        flip(app.switches["signup.age"])
        app.buttons["signup.submit"].tap()

        let notice = app.staticTexts["signup.notice"]
        XCTAssertTrue(notice.waitForExistence(timeout: 10),
                      "no notice: \(app.staticTexts["signup.problem"].exists ? app.staticTexts["signup.problem"].label : "no answer")")
        XCTAssertTrue(notice.label.contains("someone@example.com"))
        XCTAssertEqual(app.switches["signup.terms"].value as? String, "0", "consent is per submission")
        XCTAssertEqual(app.switches["signup.age"].value as? String, "0")
        XCTAssertFalse(app.buttons["signup.submit"].isEnabled)
        attach(app, name: "01c-create-account-sent")
    }

    /// A Toggle's own switch sits at its trailing edge; tapping the middle
    /// lands on the label, which does not always flip it.
    private func flip(_ toggle: XCUIElement) {
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
    }

    /// sign in → today → month → day sheet → event → complete, all on fixtures.
    func testScheduleOnFixtures() {
        let app = launch(mock: true)
        signIn(app)

        let schedule = app.tabBars.buttons["Schedule"]
        XCTAssertTrue(schedule.waitForExistence(timeout: 20))
        for tab in ["Schedule", "Coach", "Analytics", "You"] {
            XCTAssertTrue(app.tabBars.buttons[tab].exists, "missing tab: \(tab)")
        }

        // Day: the fixture day carries four events.
        let pushDay = app.buttons["event.card.Fixture Push Day"]
        XCTAssertTrue(pushDay.waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["event.card.Fixture Run"].exists)
        XCTAssertTrue(app.staticTexts["schedule.meals"].label.contains("1114 kcal"))
        attach(app, name: "02-day")

        // Month: the fourth event is the overflow count; it opens the day sheet.
        // Day/Month is a toolbar menu now, not a segmented control (ux-review §3.2).
        app.buttons["schedule.period"].tap()
        app.buttons["Month"].tap()
        let more = app.buttons["schedule.month.more.2026-09-08"]
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        attach(app, name: "03-month")
        more.tap()
        XCTAssertTrue(app.buttons["event.card.Fixture Run"].waitForExistence(timeout: 10))
        attach(app, name: "04-day-sheet")

        // Event: the synced run shows its provider badge; completing it flips the button.
        openEvent(app, card: "Fixture Run")
        XCTAssertTrue(app.otherElements["schedule.event.synced"].waitForExistence(timeout: 10)
            || app.staticTexts["Synced from COROS"].waitForExistence(timeout: 5))
        attach(app, name: "05-event")
        openEventMenu(app)
        let complete = app.buttons["schedule.event.complete"]
        XCTAssertTrue(complete.waitForExistence(timeout: 5))
        XCTAssertEqual(complete.label, "Mark as Complete")
        complete.tap()
        // The menu closes with the tap, so the flip is read off the sheet:
        // a completed workout says so under its type badge.
        let done = app.descendants(matching: .any)["schedule.event.completed"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10), "the sheet never said the workout was complete")
        attach(app, name: "06-completed")
    }

    /// #167 / D-032: a toast posted while a sheet is up renders over it, and a
    /// tap on the sheet beneath a live toast still lands — `ToastHost` sits in
    /// its own passthrough window above the app's.
    func testToastFloatsOverTheSheetOnFixtures() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockFail", "events"]
        app.launch()
        signIn(app)

        openEvent(app, card: "Fixture Run")
        app.buttons["schedule.event.title"].tap()
        let field = app.textFields["schedule.event.title.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText(" PM\n")
        let toast = app.staticTexts["toast.failure"]
        XCTAssertTrue(toast.waitForExistence(timeout: 10))
        XCTAssertTrue(toast.isHittable, "the toast is on top, not under the sheet")
        XCTAssertTrue(app.buttons["schedule.event.title"].exists, "the sheet is still up")
        attach(app, name: "19-toast-over-sheet")

        // Passthrough: with the toast showing, the sheet's own controls take the tap.
        XCTAssertTrue(toast.exists)
        openEventMenu(app)
        let complete = app.buttons["schedule.event.complete"]
        XCTAssertTrue(complete.waitForExistence(timeout: 5))
        complete.tap()
        let done = app.descendants(matching: .any)["schedule.event.completed"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10), "the tap under the toast never landed")
    }

    /// sign in → event → Start Workout → a ghost commits on focus → the first
    /// saves fail, the chip says so, the retry clears it → Finish → confirm →
    /// summary streams → Back. All on fixtures (W4).
    func testTrackerOnFixtures() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockFailOnce", "save", "3"]
        app.launch()
        signIn(app)

        openEvent(app, card: "Fixture Push Day")
        let start = app.buttons["schedule.event.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        XCTAssertEqual(start.label, "View / Edit Workout", "the fixture occurrence is completed")
        start.tap()

        let title = app.staticTexts["tracker.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 20))
        XCTAssertEqual(title.label, "Fixture Push Day")
        XCTAssertTrue(app.staticTexts["tracker.elapsed"].exists)
        attach(app, name: "07-tracker")

        // Focus on the shadowed row commits last time's values.
        let weight2 = app.textFields["tracker.input.fx-press.2.weight"]
        XCTAssertTrue(weight2.waitForExistence(timeout: 10))
        weight2.tap()
        XCTAssertEqual(weight2.value as? String, "110 lb")
        app.buttons["tracker.keyboard.done"].tap()

        // The first saves are refused: the chip counts the set, then the retry clears it.
        let chip = app.otherElements["tracker.sync"].firstMatch
        let syncText = app.staticTexts["1 set pending sync"]
        XCTAssertTrue(chip.waitForExistence(timeout: 10) || syncText.waitForExistence(timeout: 10))
        attach(app, name: "08-tracker-pending")
        let cleared = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: syncText)
        wait(for: [cleared], timeout: 30)

        // The set number is the warm-up toggle (#422): it turns into a W and
        // the set saves again; the summary tags it.
        let warmup = app.buttons["tracker.warmup.fx-press.2"]
        XCTAssertTrue(warmup.waitForExistence(timeout: 10))
        warmup.tap()
        XCTAssertTrue(app.buttons["Set 2 is a warm-up — tap to count it"].waitForExistence(timeout: 5))
        attach(app, name: "08b-tracker-warmup")

        // Finish: set 1 was never touched, so the gate asks first.
        app.buttons["tracker.finish"].tap()
        let finishAnyway = app.buttons["Finish anyway"]
        XCTAssertTrue(finishAnyway.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["1 planned set unlogged — recorded as 0."].exists)
        attach(app, name: "09-tracker-confirm")
        finishAnyway.tap()

        let summary = app.otherElements["tracker.summary"].firstMatch
        XCTAssertTrue(summary.waitForExistence(timeout: 20) || app.staticTexts["Workout Complete"].waitForExistence(timeout: 20))
        let coach = app.staticTexts["Strong session — a new estimated 1RM on Fixture Press."]
        XCTAssertTrue(coach.waitForExistence(timeout: 20), "the fixture stream renders")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'est. 1RM 132'")).firstMatch.exists)
        XCTAssertTrue(app.staticTexts["warm-up"].exists, "the summary tags the warm-up set")
        attach(app, name: "10-tracker-summary")

        app.buttons["tracker.summary.back"].tap()
        XCTAssertTrue(app.buttons["event.card.Fixture Push Day"].waitForExistence(timeout: 20))
        // Finished, so the card goes back to stating a time — the running
        // timer belongs to a session that is still open (ux-review §3.4).
        XCTAssertFalse(app.staticTexts["event.card.Fixture Push Day.running"].exists)
    }

    /// W17: a spoken set lands on the first empty row, Undo takes it back,
    /// and a near miss asks first. The fake recognizer plays the two
    /// utterances one mic tap each; the toggle is on because the flag is set.
    func testVoiceLoggingOnFixtures() throws {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockSpeech", "Fixture Press 115 for 4;fixture prss 120 for 3"]
        app.launch()
        signIn(app)

        openEvent(app, card: "Fixture Push Day")
        let start = app.buttons["schedule.event.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        start.tap()
        let mic = app.buttons["tracker.voice"]
        XCTAssertTrue(mic.waitForExistence(timeout: 20), "the toggle is on, so the header has the mic")
        XCTAssertTrue(app.staticTexts["tracker.title"].exists)
        let weight1 = app.textFields["tracker.input.fx-press.1.weight"]
        XCTAssertTrue(weight1.waitForExistence(timeout: 10))
        let shownBefore = weight1.value as? String

        mic.tap()
        let applied = app.staticTexts["tracker.voice.applied"]
        XCTAssertTrue(applied.waitForExistence(timeout: 10))
        XCTAssertEqual(applied.label, "Logged Fixture Press · 115 lb × 4")
        XCTAssertEqual(weight1.value as? String, "115")
        XCTAssertEqual(app.textFields["tracker.input.fx-press.1.reps"].value as? String, "4")
        attach(app, name: "w17-01-voice-applied")

        // The audit with the strip up. Only the voice elements are this
        // workstream's to answer for; anything else is reported, not failed.
        try app.performAccessibilityAudit { issue in
            let identifier = issue.element?.identifier ?? ""
            guard identifier.hasPrefix("tracker.voice") else {
                print("accessibility audit (not voice): \(issue.compactDescription)")
                return true
            }
            return false
        }

        app.buttons["tracker.voice.undo"].tap()
        XCTAssertTrue(applied.waitForNonExistence(timeout: 5))
        XCTAssertEqual(weight1.value as? String, shownBefore, "undone: the row shows what it showed before the tap (its ghost)")

        mic.tap()
        let chip = app.buttons["tracker.voice.chip.fx-press"]
        XCTAssertTrue(chip.waitForExistence(timeout: 10), "a near miss asks first")
        attach(app, name: "w17-02-voice-chips")
        chip.tap()
        XCTAssertTrue(applied.waitForExistence(timeout: 10))
        XCTAssertEqual(applied.label, "Logged Fixture Press · 120 lb × 3")
        XCTAssertEqual(weight1.value as? String, "120")
    }

    /// W17: a refused sheet is a Settings line, not a dead mic.
    func testVoiceDeniedShowsTheSettingsLineOnFixtures() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockSpeech", "denied"]
        app.launch()
        signIn(app)
        openEvent(app, card: "Fixture Push Day")
        let start = app.buttons["schedule.event.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        start.tap()
        let mic = app.buttons["tracker.voice"]
        XCTAssertTrue(mic.waitForExistence(timeout: 20))
        mic.tap()
        XCTAssertTrue(app.buttons["tracker.voice.settings"].waitForExistence(timeout: 10))
        attach(app, name: "w17-03-voice-denied")
    }

    /// W17: with the toggle off there is no microphone at all.
    func testVoiceToggleOffHidesTheMicOnFixtures() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockSpeech", "off"]
        app.launch()
        signIn(app)
        openEvent(app, card: "Fixture Push Day")
        let start = app.buttons["schedule.event.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        start.tap()
        XCTAssertTrue(app.staticTexts["tracker.title"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["tracker.voice"].exists)
    }

    /// ux-review §3.4: back out of a running workout and the day card says so
    /// — a live timer instead of the scheduled time — and takes you straight
    /// back into the tracker. Under the mock a non-peek `bootstrap` starts the
    /// session seven minutes before the fixed clock, so the card counts from
    /// 7:00 (ios/CLAUDE.md).
    func testRunningWorkoutIsVisibleFromTheDayOnFixtures() {
        let app = launch(mock: true)
        signIn(app)

        openEvent(app, card: "Fixture Run")
        let start = app.buttons["schedule.event.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        start.tap()

        let title = app.staticTexts["tracker.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 20))
        XCTAssertEqual(title.label, "Fixture Run")

        app.buttons["tracker.back"].tap()

        let card = app.buttons["event.card.Fixture Run"]
        XCTAssertTrue(card.waitForExistence(timeout: 20))
        let running = app.staticTexts["event.card.Fixture Run.running"]
        XCTAssertTrue(running.waitForExistence(timeout: 10), "the day card says nothing about the running workout")
        XCTAssertTrue(app.staticTexts["In progress"].exists)
        // Seven minutes, not 325 hours: the mock's start is on its fixed clock
        // and the system ticks this label, so `TrackerHost` moves the one into
        // the other's frame. A slow runner adds seconds, never minutes.
        XCTAssertNotNil(
            running.label.range(of: "^7:[0-1][0-9]$", options: .regularExpression),
            "the card's timer reads \(running.label), not the session's elapsed"
        )
        attach(app, name: "20-day-running")

        // The card's own tap reopens the tracker, not the event sheet.
        card.tap()
        XCTAssertTrue(title.waitForExistence(timeout: 20), "the card did not reopen the tracker")
        XCTAssertFalse(app.buttons["schedule.event.title"].exists, "the event sheet came up instead")
        attach(app, name: "21-tracker-resumed")
    }

    /// The live flavour: a real sign-in against the local stack.
    func testSignInRevealsTheFourTabs() throws {
        let app = launch(mock: false)
        signIn(app)

        let schedule = app.tabBars.buttons["Schedule"]
        guard schedule.waitForExistence(timeout: 20) else {
            throw XCTSkip("no local Supabase stack reachable from this simulator")
        }
        // A signed build keeps this session in the Keychain, and every later
        // `launch(mock: false)` would open signed in instead of on sign-in.
        addTeardownBlock { @MainActor in
            app.tabBars.buttons["You"].tap()
            // The settings list's button, or the bare one a failed profile
            // load shows in its place.
            let signOut = app.buttons.matching(
                NSPredicate(format: "identifier == 'you.signout' OR label == 'Sign out'")
            ).firstMatch
            for _ in 0..<6 where !signOut.isHittable { app.swipeUp() }
            signOut.tap()
            // Sign-out runs in a Task; the next test's launch kills the app,
            // so wait for it to land rather than trusting the tap.
            XCTAssertTrue(app.textFields["signin.email"].waitForExistence(timeout: 10),
                          "sign-out never returned to sign-in")
        }
        for tab in ["Schedule", "Coach", "Analytics", "You"] {
            XCTAssertTrue(app.tabBars.buttons[tab].exists, "missing tab: \(tab)")
        }
        attach(app, name: "07-schedule-live")
        app.tabBars.buttons["You"].tap()
        attach(app, name: "08-you")
    }

    // MARK: - W6 · the coach

    /// sign in → Coach → send → streamed text → confirmation card → Confirm →
    /// tools-off follow-up → the conversation list, all on fixtures. The mock
    /// streams `chat-stream.ndjson` line by line and answers `/api/coach-tool`.
    func testCoachOnFixtures() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockHasKey"]
        app.launch()
        signIn(app)

        let coachTab = app.tabBars.buttons["Coach"]
        XCTAssertTrue(coachTab.waitForExistence(timeout: 20))
        coachTab.tap()

        // The header carries the model badge (U31) and the thread is empty.
        XCTAssertTrue(app.staticTexts["coach.model"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["coach.model"].label, "Opus 5.5")
        XCTAssertTrue(app.otherElements["coach.empty"].exists)
        attach(app, name: "11-coach-empty")

        let composer = app.textFields["coach.composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        type("skip next week", into: composer)

        // The card replaces the composer once the stream ends; the label is the server's.
        let card = app.otherElements["coach.card"]
        tapUntil(app.buttons["coach.send"], shows: card)
        XCTAssertEqual(app.staticTexts["coach.card.label"].label, "Delete: Fixture Push Day · Tue, Sep 29 (this instance)")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH 'Clearing it'")).firstMatch.exists)
        XCTAssertFalse(app.textFields["coach.composer"].exists)
        attach(app, name: "12-coach-card")

        let followUp = app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH 'Done — Fixture Push Day'")).firstMatch
        tapUntil(app.buttons["coach.card.confirm"], shows: followUp)
        XCTAssertTrue(app.textFields["coach.composer"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.otherElements["coach.card"].exists)
        attach(app, name: "13-coach-followup")

        // The thread is a stored conversation, titled from its first message.
        app.buttons["coach.conversations"].tap()
        XCTAssertTrue(app.otherElements["coach.conversations.list"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["skip next week"].waitForExistence(timeout: 10))
        attach(app, name: "14-coach-conversations")
    }

    /// Without a key the tab opens on the key-setup state; saving one through
    /// the sheet unblocks the composer and the next turn streams.
    func testCoachKeySetupOnFixtures() {
        let app = launch(mock: true)
        signIn(app)

        let coachTab = app.tabBars.buttons["Coach"]
        XCTAssertTrue(coachTab.waitForExistence(timeout: 20))
        coachTab.tap()

        let add = app.buttons["coach.keysetup.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        // No key, no composer at all — the full-screen CTA is the only move.
        XCTAssertFalse(app.textFields["coach.composer"].exists)
        attach(app, name: "15-coach-key-setup")

        add.tap()
        let field = app.secureTextFields["key.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        type("sk-ant-api03-mock-key-0000000000", into: field)
        app.buttons["key.save"].tap()

        // The sheet closes, the profile now reports a key, the thread is open.
        XCTAssertTrue(app.otherElements["coach.empty"].waitForExistence(timeout: 10))
        let composer = app.textFields["coach.composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        XCTAssertTrue(composer.isEnabled)
        type("hi", into: composer)
        app.buttons["coach.send"].tap()
        XCTAssertTrue(app.otherElements["coach.card"].waitForExistence(timeout: 20))
        attach(app, name: "16-coach-key-saved")
    }

    /// A fresh account (W13, U32): sign in → the welcome flow → Next through
    /// it, copying the starter plan on the way → Start training → the Schedule
    /// tab shows the setup card with the copy ticked → its key button lands on
    /// the You tab's key sheet. All on fixtures (`-apexMockFreshUser`).
    func testOnboardingOnFixtures() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockFreshUser"]
        app.launch()
        signIn(app)

        let title = app.staticTexts["onboarding.welcome.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 20))
        XCTAssertEqual(title.label, "Welcome to Apex")
        // Four pages, one step each (D-O05), and the dots are the only
        // progress indicator (ux-review §3.9) — they carry the count as a
        // value, not as text.
        let dots = app.otherElements["onboarding.welcome.count"]
        XCTAssertEqual(dots.value as? String, "1 of 4")
        attach(app, name: "w13-01-welcome")

        // Page two brings its own button: the starter plan, with the web's toast.
        let next = app.buttons["onboarding.welcome.next"]
        next.tap()
        XCTAssertTrue(app.staticTexts["Put something on it"].waitForExistence(timeout: 5))
        XCTAssertEqual(dots.value as? String, "2 of 4")
        let copy = app.buttons["onboarding.welcome.action"]
        XCTAssertTrue(copy.waitForExistence(timeout: 5))
        copy.tap()
        // A prefix: #392 added where the plan lands ("… for the next 4 weeks").
        let toast = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Added 3 recurring workouts")).firstMatch
        XCTAssertTrue(toast.waitForExistence(timeout: 10))
        attach(app, name: "w13-02-welcome-copied")

        // The last page is the coach: its key button, the goal row, and the
        // key help page on the web.
        for _ in 0..<2 { next.tap() }
        XCTAssertTrue(app.staticTexts["Meet your coach"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["onboarding.welcome.title.goal"].exists)
        XCTAssertEqual(dots.value as? String, "4 of 4")
        XCTAssertEqual(next.label, "Start training")
        attach(app, name: "w13-03-welcome-last")
        next.tap()

        // The card, over the fixture day, with the copy already ticked.
        let card = app.otherElements["onboarding.nudge"]
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["event.card.Fixture Push Day"].waitForExistence(timeout: 20))
        // Collapsed it is one line; the rows are one tap away (ux-review §3.2).
        XCTAssertEqual(app.staticTexts["onboarding.nudge.score"].label, "1 of 3")
        app.buttons["onboarding.nudge.summary"].tap()
        XCTAssertFalse(app.buttons["onboarding.nudge.action.template"].exists, "a done row has no button")
        attach(app, name: "w13-04-nudge")

        // Its key button: the You tab, key sheet up.
        tapUntil(app.buttons["onboarding.nudge.action.key"], shows: app.secureTextFields["key.field"])
        attach(app, name: "w13-05-nudge-to-key")
        app.buttons["Close"].firstMatch.tap()

        // Back on Schedule the card is still there; closing it persists (the
        // UI-test world does not write the flag — SetupNudgeDismissal).
        app.tabBars.buttons["Schedule"].tap()
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        app.buttons["onboarding.nudge.dismiss"].tap()
        XCTAssertFalse(card.waitForExistence(timeout: 2))
        attach(app, name: "w13-06-nudge-dismissed")
    }

    /// sign in → the day → rename the run inline → delete this day only on the
    /// series → link a circuit exercise into the superset → delete the run →
    /// the "+" opens the builder. All on fixtures; the mock replays every write
    /// into the next schedule read (W7).
    func testEventEditsOnFixtures() {
        let app = launch(mock: true)
        signIn(app)

        // Rename inline: tap the title, retype, submit.
        openEvent(app, card: "Fixture Run")
        let title = app.buttons["schedule.event.title"]
        title.tap()
        let field = app.textFields["schedule.event.title.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "Fixture Run".count) + "Fixture Run PM\n")
        let renamed = app.buttons["schedule.event.title"]
        let renamedShows = expectation(for: NSPredicate(format: "label == %@", "Fixture Run PM"), evaluatedWith: renamed)
        wait(for: [renamedShows], timeout: 10)
        attach(app, name: "17-renamed")

        // Delete the one-off: the confirm names the workout, the card leaves the day.
        openEventMenu(app)
        let deleteLink = app.buttons["schedule.event.delete"]
        XCTAssertTrue(deleteLink.waitForExistence(timeout: 5))
        deleteLink.tap()
        let confirm = app.buttons["schedule.event.delete.confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        XCTAssertEqual(confirm.label, "Delete workout")
        attach(app, name: "18-delete-one-off")
        confirm.tap()
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.buttons["event.card.Fixture Run PM"])
        wait(for: [gone], timeout: 10)
        XCTAssertFalse(app.buttons["event.card.Fixture Run"].exists)

        // The series: "This day only" skips the occurrence; the other days stay.
        openEvent(app, card: "Fixture Push Day")
        openEventMenu(app)
        let seriesDelete = app.buttons["schedule.event.delete"]
        XCTAssertTrue(seriesDelete.waitForExistence(timeout: 5))
        seriesDelete.tap()
        let thisDay = app.buttons["schedule.event.delete.confirm"]
        XCTAssertTrue(thisDay.waitForExistence(timeout: 5))
        XCTAssertEqual(thisDay.label, "This day only")
        XCTAssertTrue(app.buttons["schedule.event.delete.series"].exists)
        attach(app, name: "19-delete-this-day")
        thisDay.tap()
        let skipped = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.buttons["event.card.Fixture Push Day"])
        wait(for: [skipped], timeout: 10)
        // Next week's occurrence is still on the calendar.
        app.buttons["Next"].tap()
        app.buttons["Next"].tap()
        app.buttons["Next"].tap()
        app.buttons["Next"].tap()
        app.buttons["Next"].tap()
        app.buttons["Next"].tap()
        app.buttons["Next"].tap()
        XCTAssertTrue(app.buttons["event.card.Fixture Push Day"].waitForExistence(timeout: 10))
        tapToday(app)

        // Edit exercises on the circuit: link the plank into the superset, save, reopen.
        openEvent(app, card: "Fixture Circuit")
        openEventMenu(app)
        let editExercises = app.buttons["schedule.event.edit.exercises"]
        XCTAssertTrue(editExercises.waitForExistence(timeout: 10))
        editExercises.tap()
        let editor = app.otherElements["schedule.event.exercises"]
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        let link = app.buttons["editor.link.fx-c3"]
        XCTAssertTrue(link.waitForExistence(timeout: 5))
        XCTAssertEqual(link.label, "Link with above")
        scrollClear(link, of: app.buttons["editor.save"], in: editor)
        link.tap()
        XCTAssertEqual(link.label, "Unlink")
        attach(app, name: "20-edit-exercises")
        app.buttons["editor.save"].tap()
        let closed = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: editor)
        wait(for: [closed], timeout: 10)
        openEvent(app, card: "Fixture Circuit")
        XCTAssertTrue(app.descendants(matching: .any)["Superset A"].waitForExistence(timeout: 5))
        attach(app, name: "21-superset-of-three")
        app.buttons["Close"].firstMatch.tap()

        // The "+" offers a workout or a meal (W10); the builder is the first item.
        let add = app.buttons["schedule.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        tapAddWorkout(app)
        XCTAssertTrue(app.otherElements["builder"].waitForExistence(timeout: 10) || app.staticTexts["Add Workout"].waitForExistence(timeout: 5))
        attach(app, name: "22-builder-entry")
    }

    /// "+" → the library → the fixture template → the coach fills the form
    /// from the recorded builder stream → Apply → the workout is on the day.
    func testBuilderOnFixtures() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockHasKey"]
        app.launch()
        signIn(app)
        let add = app.buttons["schedule.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 20))
        add.tap()
        tapAddWorkout(app)
        let template = app.buttons["builder.template.ios-fixture-template"]
        XCTAssertTrue(template.waitForExistence(timeout: 10))
        attach(app, name: "23-builder-search")
        template.tap()
        let titleField = app.textFields["builder.title.field"]
        XCTAssertTrue(titleField.waitForExistence(timeout: 10))
        XCTAssertEqual(titleField.value as? String, "Fixture Template Push")
        attach(app, name: "24-builder-form")

        // The coach: one turn, the draft tool reduces server-side, the form follows.
        app.buttons["builder.coach.toggle"].tap()
        let composer = app.textViews["coach.composer"].firstMatch.exists ? app.textViews["coach.composer"].firstMatch : app.textFields["coach.composer"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        type("add fixture press 3x8", into: composer)
        app.buttons["coach.send"].tap()
        // The draft tool reduced server-side (the mock keeps the form's own title when the
        // coach names none) and the tools-off follow-up confirms it in the thread.
        let followUp = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Review the form and press Apply'")).firstMatch
        XCTAssertTrue(followUp.waitForExistence(timeout: 20))
        XCTAssertFalse(app.otherElements["coach.card"].exists, "the builder's coach never shows a card")
        XCTAssertEqual(titleField.value as? String, "Fixture Template Push")
        attach(app, name: "25-builder-coach")

        // Re-sent if dropped: the keyboard's first-show tip was up under the sheet once in CI.
        tapUntil(app.buttons["builder.apply"], shows: app.buttons["event.card.Fixture Template Push"])
        attach(app, name: "26-builder-applied")
    }

    /// Edit a series occurrence in the builder → Save changes → the scope bar →
    /// This event only → the day shows the detached, renamed workout.
    func testBuilderScopeOnFixtures() {
        let app = launch(mock: true)
        signIn(app)
        openEvent(app, card: "Fixture Push Day")
        openEventMenu(app)
        let editWorkout = app.buttons["schedule.event.edit.workout"]
        XCTAssertTrue(editWorkout.waitForExistence(timeout: 10))
        editWorkout.tap()
        let titleField = app.textFields["builder.title.field"]
        XCTAssertTrue(titleField.waitForExistence(timeout: 10))
        type(" (solo)", into: titleField)
        app.buttons["builder.apply"].tap()
        let scope = app.buttons["builder.scope.occurrence"]
        XCTAssertTrue(scope.waitForExistence(timeout: 5))
        attach(app, name: "27-builder-scope")
        scope.tap()
        XCTAssertTrue(app.buttons["event.card.Fixture Push Day (solo)"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["event.card.Fixture Push Day"].exists)
        attach(app, name: "28-builder-detached")
    }

    /// Taps a field and types once it has keyboard focus — a type sent a beat
    /// early fails with "Neither element nor any descendant has keyboard focus"
    /// on a starved runner (the `testCoachKeySetupOnFixtures` flake). Then it
    /// waits for the field to read back exactly what it should: the simulator's
    /// keyboard drops keystrokes under the same starvation (a token minted as
    /// "Claud"), its first-show "slide to type" tip swallows them outright, and
    /// the read itself can lag the keystrokes. What did land is erased, the
    /// erase is proven before the retype — a dropped delete once minted
    /// "CClaude Code", and a suffix check accepted it — and the text is typed
    /// again, twice at most.
    private func type(_ text: String, into field: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(field.waitForExistence(timeout: 10), "missing field: \(field)", file: file, line: line)
        let secure = field.elementType == .secureTextField
        // An empty field reads back its placeholder, so typing either extends
        // `before` (text) or replaces it (a placeholder): the base is `before`
        // only while the value still starts with it.
        let before = field.value as? String ?? ""
        func read() -> String { field.value as? String ?? "" }
        func base(of value: String) -> String { value.hasPrefix(before) ? before : "" }
        // A secure field reads back bullets, so it is judged by count; autocorrect may recase the rest.
        func whole(_ value: String) -> Bool {
            secure ? value.count == base(of: value).count + text.count : value.lowercased() == (base(of: value) + text).lowercased()
        }
        // The value can lag the keystrokes on a starved runner: give it a moment to settle.
        func settles(_ predicate: @escaping (String) -> Bool) -> Bool {
            let matches = NSPredicate { object, _ in predicate((object as? XCUIElement)?.value as? String ?? "") }
            return XCTWaiter().wait(for: [expectation(for: matches, evaluatedWith: field)], timeout: 3) == .completed
        }
        // A tap on a field that already holds text would move the cursor, so it is sent only to win focus.
        func focus() {
            let focused = NSPredicate { object, _ in (object as? XCUIElement)?.value(forKey: "hasKeyboardFocus") as? Bool == true }
            for _ in 0..<3 {
                if focused.evaluate(with: field) { return }
                field.tap()
                if XCTWaiter().wait(for: [expectation(for: focused, evaluatedWith: field)], timeout: 3) == .completed { return }
            }
        }

        var after = before
        for _ in 0..<3 {
            focus()
            field.typeText(text)
            if settles(whole) { return }
            after = read()
            if whole(after) { return }
            // Erase what this attempt added and prove the field is back to `before` before typing again.
            var erased = false
            for _ in 0..<3 {
                let landed = after.count - base(of: after).count
                if landed > 0 {
                    focus()
                    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: landed))
                }
                if settles({ $0 == before }) { erased = true; break }
                after = read()
                if after == before { erased = true; break }
            }
            if !erased { break }
        }
        XCTFail("typing \"\(text)\" into \(field) never landed whole: it reads \"\(read())\" (was \"\(before)\")", file: file, line: line)
    }

    /// Taps a control and waits for what it should open.
    ///
    /// One tap, for the same reason as `openEvent`: the re-sends this helper
    /// used to make (#192) hid every dropped tap inside a passing test, and
    /// CI's `-retry-tests-on-failure` re-runs the whole test instead, on the
    /// record.
    private func tapUntil(_ button: XCUIElement, shows target: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(button.waitForExistence(timeout: 20), "missing: \(button)", file: file, line: line)
        button.tap()
        XCTAssertTrue(target.waitForExistence(timeout: 10), "\(target) never appeared after tapping \(button)", file: file, line: line)
    }

    /// sign in → Analytics → six seeded tiles → tap a bar pins its value →
    /// Edit → the KPI to the bottom, the tonnage tile tall → Done → the order
    /// survives a tab switch. All on fixtures (W9).
    func testAnalyticsDashboardOnFixtures() {
        let app = launch(mock: true)
        signIn(app)
        let tab = app.tabBars.buttons["Analytics"]
        tapUntil(tab, shows: app.otherElements["tile.card.ios-fixture-tile-sessions"])
        XCTAssertTrue(app.staticTexts["analytics.count"].label.hasPrefix("6 tiles"))
        let tonnage = app.otherElements["tile.card.ios-fixture-tile-tonnage"]
        XCTAssertTrue(tonnage.exists)
        attach(app, name: "29-analytics")

        // A tap on the bar chart pins the bucket's card (U13): the Sep 7 bar sits
        // under the card's second column.
        let pinned = app.staticTexts["830 lb"].firstMatch
        for _ in 0..<3 where !pinned.exists {
            tonnage.coordinate(withNormalizedOffset: CGVector(dx: 0.38, dy: 0.62)).tap()
            _ = pinned.waitForExistence(timeout: 4)
        }
        XCTAssertTrue(pinned.exists, "the tap did not pin the bucket")
        attach(app, name: "30-analytics-scrub")

        // Edit mode: reorder and resize, then Done.
        tapUntil(app.buttons["analytics.edit"], shows: app.collectionViews["analytics.editlist"])
        // The segmented control's identifier rides on each of its buttons.
        let large = app.buttons.matching(identifier: "tile.height.ios-fixture-tile-tonnage").matching(NSPredicate(format: "label == 'L'")).firstMatch
        XCTAssertTrue(large.waitForExistence(timeout: 5))
        large.tap()
        attach(app, name: "31-analytics-edit")
        let sessionsRow = app.otherElements["tile.editrow.ios-fixture-tile-sessions"]
        let distanceRow = app.otherElements["tile.editrow.ios-fixture-tile-distance"]
        let handle = sessionsRow.buttons.matching(NSPredicate(format: "label CONTAINS 'Reorder'")).firstMatch
        if handle.exists {
            handle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
                .press(forDuration: 0.6, thenDragTo: distanceRow.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1.2)))
        }
        app.buttons["analytics.edit.done"].tap()
        XCTAssertTrue(app.scrollViews["analytics.dashboard"].waitForExistence(timeout: 10))
        // The layout write landed on the mock and survives a tab switch.
        app.tabBars.buttons["Schedule"].tap()
        tapUntil(tab, shows: app.otherElements["tile.card.ios-fixture-tile-tonnage"])
        XCTAssertTrue(app.otherElements["tile.card.ios-fixture-tile-tonnage"].exists)
        attach(app, name: "32-analytics-reordered")
    }

    /// "+" → the builder → Tonnage → the preview draws → the coach fills the
    /// title and the chart type from `chat-stream-analytics.ndjson` → Save →
    /// the new tile is on the dashboard (W9).
    func testTileBuilderOnFixtures() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockHasKey"]
        app.launch()
        signIn(app)
        tapUntil(app.tabBars.buttons["Analytics"], shows: app.otherElements["tile.card.ios-fixture-tile-sessions"])
        tapUntil(app.buttons["analytics.add"], shows: app.textFields["analytics.builder.title"])
        attach(app, name: "33-builder-form")

        // A measure makes the draft valid; the server's preview draws. The
        // measure is a row that opens a searchable sheet now (ux-review §3.7),
        // so the option is reached through it — its identifier is unchanged.
        let form = app.scrollViews["analytics.builder.form"]
        let measureRow = app.buttons["series.s1.measure"]
        var swipes = 0
        while !measureRow.isHittable, swipes < 4 { form.swipeUp(); swipes += 1 }
        measureRow.tap()
        type("tonnage", into: app.textFields["series.s1.measure.search"])
        let tonnage = app.buttons["series.s1.measure.tonnage"]
        XCTAssertTrue(tonnage.waitForExistence(timeout: 10))
        tonnage.tap()
        // The preview is pinned under the title: it needs no scrolling to.
        let preview = app.otherElements["analytics.builder.preview"]
        XCTAssertTrue(preview.waitForExistence(timeout: 10))
        attach(app, name: "34-builder-preview")

        // Save with no title: the server refuses, and the refusal is a line in
        // the sheet above the buttons — not a toast under it (the build-6 device run).
        app.buttons["analytics.builder.save"].tap()
        let refusal = app.staticTexts["analytics.builder.saveproblem"]
        XCTAssertTrue(refusal.waitForExistence(timeout: 10))
        XCTAssertEqual(refusal.label, "Give the tile a title")
        attach(app, name: "34b-builder-refused")

        // The coach: one turn, the chart-draft tool reduces server-side, the form follows.
        app.buttons["analytics.builder.coach.toggle"].tap()
        let composer = app.textViews["coach.composer"].firstMatch.exists ? app.textViews["coach.composer"].firstMatch : app.textFields["coach.composer"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        type("weekly tonnage as bars", into: composer)
        app.buttons["coach.send"].tap()
        let followUp = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Review the form and press Save'")).firstMatch
        XCTAssertTrue(followUp.waitForExistence(timeout: 20))
        XCTAssertFalse(app.otherElements["coach.card"].exists, "the builder's coach never shows a card")
        let titleField = app.textFields["analytics.builder.title"]
        XCTAssertEqual(titleField.value as? String, "Fixture weekly tonnage")
        attach(app, name: "35-builder-coach")

        app.buttons["analytics.builder.save"].tap()
        // The count line at the top says it landed; the card itself is at the
        // bottom of a lazy stack and exists only once scrolled to.
        let seven = expectation(for: NSPredicate(format: "label BEGINSWITH '7 tiles'"), evaluatedWith: app.staticTexts["analytics.count"])
        wait(for: [seven], timeout: 15)
        // The phone minted the id; the card is known by the title the coach gave it.
        let saved = app.staticTexts["Fixture weekly tonnage"].firstMatch
        let dashboard = app.scrollViews["analytics.dashboard"]
        swipes = 0
        while !saved.exists, swipes < 8 { dashboard.swipeUp(); swipes += 1 }
        XCTAssertTrue(saved.waitForExistence(timeout: 5))
        attach(app, name: "36-builder-saved")
    }

    /// The kebab: Duplicate adds "(copy)" at the bottom; Delete needs its
    /// confirming tap and the tile leaves the dashboard (W9).
    func testTileKebabOnFixtures() {
        let app = launch(mock: true)
        signIn(app)
        tapUntil(app.tabBars.buttons["Analytics"], shows: app.otherElements["tile.card.ios-fixture-tile-sessions"])
        app.buttons["tile.menu.ios-fixture-tile-sessions"].tap()
        let duplicate = app.buttons["Duplicate"]
        XCTAssertTrue(duplicate.waitForExistence(timeout: 5))
        duplicate.tap()
        let seven = expectation(for: NSPredicate(format: "label BEGINSWITH '7 tiles'"), evaluatedWith: app.staticTexts["analytics.count"])
        wait(for: [seven], timeout: 10)
        // The copy is at the bottom of a lazy stack: scroll until it exists.
        let copy = app.staticTexts["Sessions (copy)"]
        let dashboard = app.scrollViews["analytics.dashboard"]
        var swipes = 0
        while !copy.exists, swipes < 8 { dashboard.swipeUp(); swipes += 1 }
        XCTAssertTrue(copy.waitForExistence(timeout: 5))
        attach(app, name: "37-tile-duplicated")
        swipes = 0
        while !app.buttons["tile.menu.ios-fixture-tile-sessions"].isHittable, swipes < 8 { dashboard.swipeDown(); swipes += 1 }

        app.buttons["tile.menu.ios-fixture-tile-sessions"].tap()
        let delete = app.buttons["Delete"]
        XCTAssertTrue(delete.waitForExistence(timeout: 5))
        delete.tap()
        let confirm = app.buttons["Confirm delete"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        attach(app, name: "38-tile-delete")
        confirm.tap()
        let six = expectation(for: NSPredicate(format: "label BEGINSWITH '6 tiles'"), evaluatedWith: app.staticTexts["analytics.count"])
        wait(for: [six], timeout: 10)
        XCTAssertFalse(app.otherElements["tile.card.ios-fixture-tile-sessions"].exists)
    }

    private func attach(_ app: XCUIApplication, name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    // MARK: - W16 MT · updated terms while signed in

    /// sign in with updated terms published (`-apexMockTermsStale`) → the
    /// re-acceptance screen covers the tabs, naming what was accepted
    /// before → Accept stays off until the box is ticked → tick → Accept →
    /// the tabs, with the schedule loading again.
    func testUpdatedTermsAreAcceptedInTheApp() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockTermsStale"]
        app.launch()
        signIn(app)

        let title = app.staticTexts["terms.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 20), "the gate covers the tabs")
        XCTAssertEqual(title.label, "Our terms have changed")
        XCTAssertFalse(app.tabBars.buttons["Schedule"].isHittable, "the tabs are covered, not reachable")
        let accept = app.buttons["terms.accept"]
        XCTAssertFalse(accept.isEnabled, "not until the box is ticked")
        attach(app, name: "w16-mt-01-terms")

        let toggle = app.switches["terms.accept.toggle"].firstMatch
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        XCTAssertTrue(accept.isEnabled)
        accept.tap()

        let schedule = app.tabBars.buttons["Schedule"]
        XCTAssertTrue(schedule.waitForExistence(timeout: 15), "accepting brings the tabs back")
        let card = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'event.card.'")).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 15), "and the schedule loads its workouts again")
        attach(app, name: "w16-mt-02-accepted")
    }

    /// Terms §12 and App Store 5.1.1(v): with updated terms unaccepted, the
    /// screen's fold → Export my data → saved in Files → Delete account → the
    /// You tab's own confirmation → signed out. Signing back in meets the
    /// screen again: the mock's terms are still stale, so nothing on the way
    /// out posted an acceptance.
    func testExportAndDeleteFromTheTermsScreenWithoutAccepting() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockTermsStale"]
        app.launch()
        signIn(app)

        let title = app.staticTexts["terms.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 20), "the gate covers the tabs")
        XCTAssertFalse(app.buttons["terms.accept"].isEnabled, "the box stays unticked throughout")
        XCTAssertFalse(app.buttons["terms.data.export"].exists, "folded until asked for")
        app.buttons["terms.data"].tap()

        let export = app.buttons["terms.data.export"]
        XCTAssertTrue(export.waitForExistence(timeout: 5))
        attach(app, name: "terms-data-01-unfolded")
        export.tap()
        let saved = app.staticTexts["terms.data.export.saved"]
        saveInFiles(app, screenshot: "terms-data-02-files", until: saved)
        XCTAssertTrue(saved.waitForExistence(timeout: 15), "the screen says where it went")
        XCTAssertTrue(saved.label.contains("apex-training-export-2026-09-08"), saved.label)

        app.buttons["terms.data.delete"].tap()
        let field = app.textFields["you.delete.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5), "the You tab's delete screen, pushed")
        // Not `type(_:into:)`: this field's placeholder is the address itself,
        // so an empty field reads back as already typed. The button is the
        // check — it enables only on an exact match.
        field.tap()
        field.typeText("agent@apex.local")
        let confirm = app.buttons["you.delete.confirm"]
        XCTAssertTrue(confirm.isEnabled, "the typed address matches")
        attach(app, name: "terms-data-03-delete")
        confirm.tap()

        let email = app.textFields["signin.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 15), "deleting signs the device out")
        signIn(app)
        XCTAssertTrue(title.waitForExistence(timeout: 20), "still unaccepted: nothing posted an acceptance")
    }

    /// The gate as most athletes will meet it: terms published while the app
    /// is open, over a You tab already mounted with its own export row
    /// (`-apexMockTermsStaleOn /api/mutations-log`). You → Export my data →
    /// saved → Activity log meets the gate → the terms screen's export still
    /// opens Files and saves: two rows, one exporter each, neither shadowing
    /// the other.
    func testExportFromTheYouTabThenFromTermsPublishedMidSession() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockTermsStaleOn", "/api/mutations-log"]
        app.launch()
        signIn(app)

        let youTab = app.tabBars.buttons["You"]
        XCTAssertTrue(youTab.waitForExistence(timeout: 20))
        youTab.tap()
        let export = app.buttons["you.row.export"]
        XCTAssertTrue(export.waitForExistence(timeout: 10))
        var swipes = 0
        while !export.isHittable, swipes < 4 { app.scrollViews.firstMatch.swipeUp(); swipes += 1 }
        export.tap()
        let saved = app.staticTexts["you.row.export.saved"]
        saveInFiles(app, screenshot: "you-export-01-files", until: saved)
        XCTAssertTrue(saved.waitForExistence(timeout: 15), "the You tab's row saves too")
        XCTAssertTrue(saved.label.contains("apex-training-export-2026-09-08"), saved.label)
        attach(app, name: "you-export-02-saved")

        app.buttons["you.row.activity"].tap()
        let title = app.staticTexts["terms.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 20), "the log's read meets the newly published terms")
        app.buttons["terms.data"].tap()
        let termsExport = app.buttons["terms.data.export"]
        XCTAssertTrue(termsExport.waitForExistence(timeout: 5))
        termsExport.tap()
        let termsSaved = app.staticTexts["terms.data.export.saved"]
        saveInFiles(app, screenshot: "you-export-03-terms-files", until: termsSaved)
        XCTAssertTrue(termsSaved.waitForExistence(timeout: 15), "the terms screen's exporter is not shadowed by the You tab's")
        attach(app, name: "you-export-04-terms-saved")
    }

    /// Files' save sheet: Save, then Keep Both when the file is already there.
    /// It is there whenever an earlier export on this simulator saved the same
    /// name, and on a slow runner the prompt can come later than any fixed
    /// wait. So wait on the outcome: the row's saved label, or the prompt,
    /// answered once (no hidden retries, ci.yml #192/#195). The caller still
    /// asserts the label, and "… 2.json" still carries the dated name.
    ///
    /// Not Replace: Files removes the old item, and its index sometimes loses
    /// track of it ("Index out of sync"), then hands the app an empty result
    /// ("didPickDocumentURLs: with an empty array"). The exporter's completion
    /// never runs and the label never comes, however long the wait. Every
    /// failed attempt of the export test on 2026-11-03 and 2026-11-08 had
    /// tapped Replace. Keep Both removes nothing.
    private func saveInFiles(_ app: XCUIApplication, screenshot name: String, until saved: XCUIElement) {
        let save = app.buttons["Save"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 15), "the export opens Files to save it")
        attach(app, name: name)
        save.tap()
        let keepBoth = app.buttons["Keep Both"].firstMatch
        let settled = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in keepBoth.exists || saved.exists }, object: nil
        )
        XCTAssertEqual(XCTWaiter().wait(for: [settled], timeout: 20), .completed, "Files neither saved nor asked about the existing file")
        if !saved.exists, keepBoth.exists {
            keepBoth.tap()
            // The same budget a save without the prompt gets after Save.
            _ = saved.waitForExistence(timeout: 20)
        }
    }

    // MARK: - W11 · the You tab

    /// sign in → You → the header names the fixture user → AI connector → mint a
    /// token → the one-time reveal → Done → the token is listed → COROS → Sync
    /// now → the confirmation sheet for the matched run → Fill it → the apply
    /// toast → Apple Health (W16) reads "Writing workouts" → Activity log rows.
    /// All on fixtures; the mock answers
    /// `connect-start` with the callback itself, so Reconnect needs no browser.
    func testYouOnFixtures() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockHasKey", "-apexMockHealth", "authorized"]
        app.launch()
        signIn(app)

        let youTab = app.tabBars.buttons["You"]
        XCTAssertTrue(youTab.waitForExistence(timeout: 20))
        youTab.tap()
        let name = app.staticTexts["you.name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        XCTAssertEqual(name.label, "agent")
        let corosRow = app.buttons["you.row.coros"]
        XCTAssertTrue(corosRow.waitForExistence(timeout: 10), "the fixture deployment has COROS configured")
        XCTAssertTrue(corosRow.label.contains("Connected"))
        XCTAssertTrue(app.buttons["you.row.key"].label.contains("Saved"))
        attach(app, name: "w11-01-you")

        // AI connector: mint → reveal → Done → listed.
        app.buttons["you.row.connector"].tap()
        let createToken = app.buttons["connector.create"]
        XCTAssertTrue(createToken.waitForExistence(timeout: 10))
        XCTAssertTrue(app.otherElements["connector.token.ios-fixture laptop"].waitForExistence(timeout: 10))
        attach(app, name: "w11-02-connector")
        // The form is a row until it is asked for (ux-review §3.8).
        let tokenName = app.textFields["connector.name"]
        tapUntil(createToken, shows: tokenName)
        type("Claude Code", into: tokenName)
        app.buttons["connector.mint"].tap()
        let reveal = app.staticTexts["token.reveal.value"]
        XCTAssertTrue(reveal.waitForExistence(timeout: 10))
        XCTAssertTrue(reveal.label.hasPrefix("apx_mock_"))
        attach(app, name: "w11-03-token-reveal")
        app.buttons["token.reveal.done"].tap()
        XCTAssertTrue(app.otherElements["connector.token.Claude Code"].waitForExistence(timeout: 10))
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // COROS: Sync now → the matched run asks; the ride imports on its own.
        let coros = app.buttons["you.row.coros"]
        XCTAssertTrue(coros.waitForExistence(timeout: 10))
        coros.tap()
        let sync = app.buttons["coros.sync"]
        XCTAssertTrue(sync.waitForExistence(timeout: 10))
        attach(app, name: "w11-04-coros")
        sync.tap()
        let prompt = app.staticTexts["sync.prompt"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        XCTAssertEqual(prompt.label, "Trail Run · 7:05 AM · 5.20 mi — fill planned “Planned Morning Run”?")
        XCTAssertFalse(app.staticTexts["sync.remaining"].exists, "one match, nothing after it")
        attach(app, name: "w11-05-sync-confirm")
        app.buttons["sync.fill"].tap()
        let toast = app.staticTexts["COROS: Imported 1 activity · filled 1 planned workout"]
        XCTAssertTrue(toast.waitForExistence(timeout: 10))
        attach(app, name: "w11-06-synced")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Apple Health (W16 M1): the fake store has granted writing, the toggle is on.
        let health = app.buttons["you.row.health"]
        XCTAssertTrue(health.waitForExistence(timeout: 10))
        XCTAssertTrue(health.label.contains("Writing workouts"), health.label)
        health.tap()
        let healthStatus = app.staticTexts["health.status"]
        XCTAssertTrue(healthStatus.waitForExistence(timeout: 10))
        XCTAssertEqual(healthStatus.label, "Writing workouts")
        XCTAssertTrue(app.switches["health.writeWorkouts"].exists)
        attach(app, name: "w16-01-apple-health")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // The activity log renders the fixture's five rows with their badges.
        let activity = app.buttons["you.row.activity"]
        XCTAssertTrue(activity.waitForExistence(timeout: 10))
        var swipes = 0
        while !activity.isHittable, swipes < 4 { app.scrollViews.firstMatch.swipeUp(); swipes += 1 }
        activity.tap()
        // The rows combine their children into one element, so the type is not fixed.
        let firstRow = app.descendants(matching: .any).matching(identifier: "activity.row.0").firstMatch
        XCTAssertTrue(firstRow.waitForExistence(timeout: 10))
        XCTAssertTrue(firstRow.label.contains("Rescheduled occurrence of"), firstRow.label)
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "activity.row.4").firstMatch.exists)
        attach(app, name: "w11-07-activity")
    }

    // MARK: - W10 · Library, Blocks, Meals

    private func any(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func waitForLabel(_ element: XCUIElement, _ label: String, timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
        let matches = NSPredicate(format: "label == %@", label)
        let result = XCTWaiter().wait(for: [expectation(for: matches, evaluatedWith: element)], timeout: timeout)
        XCTAssertEqual(result, .completed, "\(element) never read “\(label)”: \(element.label)", file: file, line: line)
    }

    /// A text field's text is its `value`; its `label` is the field's name.
    private func waitForValue(_ field: XCUIElement, _ value: String, timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
        let matches = NSPredicate(format: "value == %@", value)
        let result = XCTWaiter().wait(for: [expectation(for: matches, evaluatedWith: field)], timeout: timeout)
        XCTAssertEqual(result, .completed, "\(field) never held “\(value)”: \(String(describing: field.value))", file: file, line: line)
    }

    /// sign in → You → Exercise library → the fixture definition's row → the
    /// detail with its history → Edit → a rename shows the alias hint → Save →
    /// the title and the alias line follow (the mock replays the PATCH with
    /// the handler's rename-appends-alias rule) → back → Workout library →
    /// Archive the fixture template → its button reads Restore.
    func testLibraryOnFixtures() {
        let app = launch(mock: true)
        signIn(app)
        let youTab = app.tabBars.buttons["You"]
        XCTAssertTrue(youTab.waitForExistence(timeout: 20))
        youTab.tap()
        tapUntil(app.buttons["you.row.library"], shows: app.searchFields["library.search"])
        let row = app.buttons["library.row.ios-fixture-def"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertTrue(row.label.contains("Fixture Press"), row.label)
        attach(app, name: "w10-01-library")

        let title = app.staticTexts["library.detail.title"]
        tapUntil(row, shows: title)
        XCTAssertEqual(title.label, "Fixture Press")
        XCTAssertTrue(any(app, "library.detail.sessions").waitForExistence(timeout: 10), "the history fixture answers by name")
        attach(app, name: "w10-02-exercise")

        let name = app.textFields["library.editor.name"]
        tapUntil(app.buttons["library.edit"], shows: name)
        type(" II", into: name)
        XCTAssertTrue(app.staticTexts["library.editor.renamehint"].waitForExistence(timeout: 5))
        attach(app, name: "w10-03-editor")
        app.buttons["library.editor.save"].tap()
        waitForLabel(title, "Fixture Press II")
        let aliases = app.staticTexts["library.detail.aliases"]
        XCTAssertTrue(aliases.waitForExistence(timeout: 5))
        XCTAssertTrue(aliases.label.contains("Fixture Press"), aliases.label)
        attach(app, name: "w10-04-renamed")

        app.navigationBars.buttons.element(boundBy: 0).tap()
        let archive = app.buttons["library.template.archive.ios-fixture-template"]
        XCTAssertTrue(app.otherElements["library.templates"].waitForExistence(timeout: 10))
        tapUntil(app.buttons["Workouts"], shows: archive)
        XCTAssertEqual(archive.label, "Archive")
        archive.tap()
        waitForLabel(archive, "Restore")
        attach(app, name: "w10-05-templates")
    }

    /// sign in → You → Training blocks → the base block's row says week 2 of
    /// 4 and the objective is listed → its detail: this week's attainment and
    /// the by-week table → back → "+" → New cycle → a name draws the preview,
    /// and the Monday of the fixed week lies inside the base block so the
    /// conflict line names it and Create stays off → Cancel → New block →
    /// Save → the mock's block joins the list.
    func testBlocksOnFixtures() {
        let app = launch(mock: true)
        signIn(app)
        let youTab = app.tabBars.buttons["You"]
        XCTAssertTrue(youTab.waitForExistence(timeout: 20))
        youTab.tap()
        let base = app.buttons["block.row.ios-fixture-block-base"]
        tapUntil(app.buttons["you.row.blocks"], shows: base)
        XCTAssertTrue(base.label.contains("Fixture Base Block"), base.label)
        XCTAssertTrue(base.label.contains("week 2 of 4"), base.label)
        let objective = any(app, "blocks.objective.ios-fixture-objective-1")
        XCTAssertTrue(objective.waitForExistence(timeout: 5), "the objectives section lists the fixture objective")
        XCTAssertTrue(objective.label.contains("Fixture Spring Objective"), objective.label)
        attach(app, name: "w10-06-blocks")

        tapUntil(base, shows: any(app, "block.detail.thisweek"))
        XCTAssertEqual(app.staticTexts["block.detail.week"].label, "week 2 of 4")
        let weekOne = any(app, "block.weeks.row.1")
        XCTAssertTrue(weekOne.waitForExistence(timeout: 10), "the by-week table starts at the block's first Monday")
        XCTAssertTrue(weekOne.label.contains("Aug 31"), weekOne.label)
        attach(app, name: "w10-07-block-detail")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        tapUntil(app.buttons["blocks.add"], shows: app.buttons["New cycle"])
        app.buttons["New cycle"].tap()
        let cycleName = app.textFields["blocks.cycle.name"]
        XCTAssertTrue(cycleName.waitForExistence(timeout: 10))
        type("Fixture Winter", into: cycleName)
        cycleName.typeText("\n") // Return drops the keyboard; the preview sits under it.
        let conflict = app.staticTexts["blocks.cycle.conflict"]
        if !conflict.waitForExistence(timeout: 10) { app.swipeUp() }
        XCTAssertTrue(conflict.waitForExistence(timeout: 10), "the preview names the block the cycle overlaps")
        XCTAssertTrue(conflict.label.contains("Fixture Base Block"), conflict.label)
        XCTAssertTrue(any(app, "blocks.cycle.preview.row.0").exists, "the conflict answer still carries the dated preview")
        XCTAssertFalse(app.buttons["blocks.cycle.create"].isEnabled)
        attach(app, name: "w10-08-cycle")
        app.buttons["Cancel"].tap()

        tapUntil(app.buttons["blocks.add"], shows: app.buttons["New block"])
        app.buttons["New block"].tap()
        let blockName = app.textFields["blocks.editor.name"]
        XCTAssertTrue(blockName.waitForExistence(timeout: 10))
        type("Fixture Taper", into: blockName)
        attach(app, name: "w10-09-block-editor")
        app.buttons["blocks.editor.save"].tap()
        let created = app.buttons["block.row.mock-block-1"]
        XCTAssertTrue(created.waitForExistence(timeout: 10))
        XCTAssertTrue(created.label.contains("Fixture Taper"), created.label)
        attach(app, name: "w10-10-block-created")
    }

    /// sign in → Schedule "+" → Add meal → the composer opened from Schedule
    /// has the favorites (it starts the model itself) → a chip fills the form
    /// → Add meal → the toast and the day's meals row count three → You →
    /// Meals → the day list carries the new row → open it → a fat split the
    /// server refuses shows inline → Delete → confirm → the row is gone.
    func testMealsOnFixtures() {
        let app = launch(mock: true)
        signIn(app)
        let add = app.buttons["schedule.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 20))
        let title = app.textFields["meals.composer.title"]
        tapUntil(add, shows: app.buttons["Add meal"])
        app.buttons["Add meal"].tap()
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["meals.composer.day"].label, "Tuesday, Sep 8")
        let favorite = app.buttons["meals.favorite.ios-fixture-fav-1"]
        XCTAssertTrue(favorite.waitForExistence(timeout: 10), "favorites load when the composer opens from Schedule")
        attach(app, name: "w10-11-composer")
        favorite.tap()
        waitForValue(title, "Fixture Overnight Oats", timeout: 5)
        app.buttons["meals.composer.save"].tap()
        XCTAssertTrue(app.staticTexts["Meal added"].waitForExistence(timeout: 10))
        let mealsRow = app.staticTexts.matching(NSPredicate(format: "label CONTAINS '3 meals'")).firstMatch
        XCTAssertTrue(mealsRow.waitForExistence(timeout: 10), "the day's meals row counts the new meal")
        attach(app, name: "w10-12-day-meals")

        app.tabBars.buttons["You"].tap()
        tapUntil(app.buttons["you.row.meals"], shows: app.staticTexts["meals.rollup"])
        XCTAssertTrue(app.staticTexts["meals.rollup"].label.contains("kcal"), app.staticTexts["meals.rollup"].label)
        let oats = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'meals.row.' AND label CONTAINS 'Fixture Overnight Oats'")).firstMatch
        XCTAssertTrue(oats.waitForExistence(timeout: 10))
        attach(app, name: "w10-13-meals")

        let saturated = app.textFields["meals.composer.fatsaturated"]
        tapUntil(oats, shows: saturated)
        scrollClear(saturated, of: app.buttons["meals.composer.save"], in: any(app, "meals.composer"))
        // Typing appends to what the favorite filled in, so the split is made absurd rather than
        // exact; the lower field goes first because the decimal pad would cover a row below the focused one.
        type("9999", into: saturated)
        type("1", into: app.textFields["meals.composer.fattotal"])
        app.buttons["meals.composer.save"].tap()
        let problem = app.staticTexts["meals.composer.problem"]
        XCTAssertTrue(problem.waitForExistence(timeout: 10))
        XCTAssertEqual(problem.label, "Total fat can't be less than saturated + trans")
        attach(app, name: "w10-14-composer-refusal")

        app.buttons["meals.composer.delete"].tap()
        let confirm = app.buttons["meals.composer.delete.confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.tap()
        XCTAssertTrue(app.staticTexts["Meal deleted"].waitForExistence(timeout: 10))
        XCTAssertFalse(oats.exists)
        attach(app, name: "w10-15-meal-deleted")
    }
}

/// The auth links (D-020, architecture.md §3) on the mock: an invite hand-off
/// lands on set-password and a password signs in; a spent link explains itself.
final class AuthLinkUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launchMock() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient"]
        app.launch()
        return app
    }

    func testInviteHandOffLandsOnSetPasswordAndSignsIn() {
        let app = launchMock()
        XCTAssertTrue(app.textFields["signin.email"].waitForExistence(timeout: 10))

        XCUIDevice.shared.system.open(URL(string:
            "apextraining://auth#access_token=AT&refresh_token=RT&type=invite&expires_in=3600&token_type=bearer")!)
        let newPassword = app.secureTextFields["setpassword.new"]
        XCTAssertTrue(newPassword.waitForExistence(timeout: 10))
        attach(app, name: "09-set-password")

        newPassword.tap()
        newPassword.typeText("correct-horse-battery")
        let confirm = app.secureTextFields["setpassword.confirm"]
        confirm.tap()
        confirm.typeText("correct-horse-battery")
        // The invitee has never accepted on the web: the toggle is required.
        let terms = app.switches["setpassword.terms"]
        XCTAssertTrue(terms.exists)
        terms.tap()
        app.buttons["setpassword.submit"].tap()

        XCTAssertTrue(app.tabBars.buttons["Schedule"].waitForExistence(timeout: 20))
        attach(app, name: "10-after-set-password")
    }

    func testSpentLinkExplainsItself() {
        let app = launchMock()
        XCTAssertTrue(app.textFields["signin.email"].waitForExistence(timeout: 10))
        XCUIDevice.shared.system.open(URL(string:
            "apextraining://auth#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired")!)
        let toast = app.staticTexts["toast.failure"]
        XCTAssertTrue(toast.waitForExistence(timeout: 10))
        XCTAssertTrue(toast.label.contains("already been used"), toast.label)
        XCTAssertTrue(app.textFields["signin.email"].exists)
        attach(app, name: "11-spent-link")
    }

    private func attach(_ app: XCUIApplication, name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

}

// MARK: - D-061 · runaway finish

extension SmokeUITests {
    /// Finish on a session five hours into a 60-minute plan asks when it
    /// ended before anything is recorded (docs/specs/tracker-runaway-finish
    /// R11); the unlogged-sets confirm comes first. `-apexMockRunaway` starts
    /// the mock's session five hours back.
    func testRunawayFinishAsksWhenItEnded() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockRunaway"]
        app.launch()
        signIn(app)

        openEvent(app, card: "Fixture Push Day")
        let start = app.buttons["schedule.event.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        start.tap()
        XCTAssertTrue(app.staticTexts["tracker.title"].waitForExistence(timeout: 20))

        app.buttons["tracker.finish"].tap()
        let finishAnyway = app.buttons["Finish anyway"]
        XCTAssertTrue(finishAnyway.waitForExistence(timeout: 10), "the unlogged confirm comes first")
        finishAnyway.tap()

        let finishAt = app.buttons["tracker.finish-time.finish"]
        XCTAssertTrue(finishAt.waitForExistence(timeout: 10), "the runaway card")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'has run 5 h against a 1 h plan'")).firstMatch.exists)
        XCTAssertTrue(app.buttons["tracker.finish-time.as-recorded"].exists)
        XCTAssertTrue(app.buttons["tracker.finish-time.keep"].exists)
        XCTAssertFalse(app.otherElements["tracker.summary"].exists, "nothing is recorded while it asks")
        attachShot(app, name: "11-tracker-runaway-card")

        finishAt.tap()
        let summary = app.otherElements["tracker.summary"].firstMatch
        XCTAssertTrue(summary.waitForExistence(timeout: 20) || app.staticTexts["Workout Complete"].waitForExistence(timeout: 20))
        attachShot(app, name: "12-tracker-runaway-summary")
    }

    private func attachShot(_ app: XCUIApplication, name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

// MARK: - Passkeys (docs/specs/google-passkey-signin M2)

extension SmokeUITests {
    /// `-apexMockPasskeys` is GoTrue reporting passkeys on: the sign-in screen
    /// offers the option under the password form, and the mock's passkey is
    /// always accepted, so one tap reaches the tabs (R9, R11).
    func testPasskeySignInSignsIn() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockPasskeys"]
        app.launch()

        let passkey = app.buttons["signin.passkey"]
        XCTAssertTrue(passkey.waitForExistence(timeout: 10), "the option shows when the settings say on")
        XCTAssertEqual(passkey.label, "Sign in with a passkey")
        XCTAssertTrue(app.textFields["signin.email"].exists, "email and password stay")
        passkeyShot(app, name: "passkeys-01-sign-in")

        passkey.tap()
        XCTAssertTrue(app.tabBars.buttons["Schedule"].waitForExistence(timeout: 20), "a passkey signs in")
    }

    /// You → Account → Passkeys: the mock's one passkey is listed; Add grows
    /// the list; Remove asks first, naming the passkey, and only then
    /// shrinks it (R10, R11).
    func testPasskeysListAddsAndRemoves() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockPasskeys"]
        app.launch()

        let passkey = app.buttons["signin.passkey"]
        XCTAssertTrue(passkey.waitForExistence(timeout: 10))
        passkey.tap()
        let youTab = app.tabBars.buttons["You"]
        XCTAssertTrue(youTab.waitForExistence(timeout: 20))
        youTab.tap()

        let row = app.buttons["you.row.passkeys"]
        XCTAssertTrue(row.waitForExistence(timeout: 10), "You → Account has the Passkeys row")
        row.tap()

        let menus = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'passkeys.menu.'"))
        waitForCount(menus, 1, "the mock starts with one passkey")
        let add = app.buttons["passkeys.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        waitForCount(menus, 2, "Add grows the list")
        passkeyShot(app, name: "passkeys-02-list")

        // Rename the first: menu → Rename → the alert's field → Save.
        menus.element(boundBy: 0).tap()
        let rename = app.buttons["Rename"].firstMatch
        XCTAssertTrue(rename.waitForExistence(timeout: 5))
        rename.tap()
        // SwiftUI hands an alert to UIAlertController, which drops the
        // field's and the button's identifiers: query inside the alert.
        let alert = app.alerts["Rename passkey"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5), "Rename asks for the name")
        let field = alert.textFields.firstMatch
        XCTAssertEqual(field.value as? String, "iPhone", "the field starts with the current name")
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "iPhone".count) + "Mac")
        alert.buttons["Save"].firstMatch.tap()
        let renamed = app.buttons.matching(NSPredicate(format: "label == 'Passkey options: Mac'")).firstMatch
        XCTAssertTrue(renamed.waitForExistence(timeout: 10), "the list shows the new name")
        XCTAssertEqual(menus.count, 2, "a rename neither adds nor removes")

        menus.element(boundBy: 1).tap()
        let remove = app.buttons["Remove"].firstMatch
        XCTAssertTrue(remove.waitForExistence(timeout: 5))
        remove.tap()
        // An action sheet can list its button twice (the sheet and its popover form).
        let confirm = app.buttons["passkeys.remove.confirm"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "Remove asks first")
        XCTAssertTrue(app.staticTexts["Remove “iPhone 2”?"].exists, "the confirmation names the passkey")
        XCTAssertEqual(menus.count, 2, "nothing is removed before the confirmation")
        passkeyShot(app, name: "passkeys-03-confirm")
        confirm.tap()
        waitForCount(menus, 1, "confirming removes it")
        XCTAssertTrue(renamed.exists, "the renamed one stays")
    }

    /// R8 with a backend present: GoTrue's settings say off, so neither the
    /// sign-in option nor the You → Account row shows.
    func testPasskeysStayHiddenWhenTheSettingsSayOff() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockPasskeysSettingsOff"]
        app.launch()

        XCTAssertTrue(app.textFields["signin.email"].waitForExistence(timeout: 10))
        // The settings read is the screen's own task; give it the time it takes.
        XCTAssertFalse(app.buttons["signin.passkey"].waitForExistence(timeout: 3), "no sign-in option")
        signIn(app)
        let youTab = app.tabBars.buttons["You"]
        XCTAssertTrue(youTab.waitForExistence(timeout: 20))
        youTab.tap()
        XCTAssertTrue(app.buttons["you.row.password"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["you.row.passkeys"].waitForExistence(timeout: 3), "no Passkeys row")
    }

    /// R12: the server refuses the acceptance for want of an 18+ attestation
    /// (`-apexMockTermsAgeRequired`); the terms screen says where to give it
    /// and stays up.
    func testTermsAgeRefusalNamesTheFix() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockTermsStale", "-apexMockTermsAgeRequired"]
        app.launch()
        signIn(app)

        let title = app.staticTexts["terms.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 20))
        app.switches["terms.accept.toggle"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        app.buttons["terms.accept"].tap()

        let problem = app.staticTexts["terms.problem"]
        XCTAssertTrue(problem.waitForExistence(timeout: 10))
        XCTAssertEqual(
            problem.label,
            "Finish setting up your account at apex-training.app: sign in there and confirm you are 18 or older. Then come back here."
        )
        XCTAssertTrue(title.exists, "the screen stays up")
        passkeyShot(app, name: "terms-age-refusal")
    }

    /// R12 after set-password: the password lands, the acceptance it sends is
    /// refused, and the terms screen the gate puts up opens on the sentence,
    /// before any Accept.
    func testSetPasswordAgeRefusalShowsOnTheTermsScreen() {
        let app = XCUIApplication()
        app.launchArguments += ["-apexUITest", "-apexMockClient", "-apexMockTermsStale", "-apexMockTermsAgeRequired"]
        app.launch()
        XCTAssertTrue(app.textFields["signin.email"].waitForExistence(timeout: 10))
        XCUIDevice.shared.system.open(URL(string:
            "apextraining://auth#access_token=AT&refresh_token=RT&type=invite&expires_in=3600&token_type=bearer")!)
        let newPassword = app.secureTextFields["setpassword.new"]
        XCTAssertTrue(newPassword.waitForExistence(timeout: 10))
        newPassword.tap()
        newPassword.typeText("correct-horse-battery")
        let confirm = app.secureTextFields["setpassword.confirm"]
        confirm.tap()
        confirm.typeText("correct-horse-battery")
        app.switches["setpassword.terms"].tap()
        app.buttons["setpassword.submit"].tap()

        XCTAssertTrue(app.staticTexts["terms.title"].waitForExistence(timeout: 20), "the gate still asks")
        let problem = app.staticTexts["terms.problem"]
        XCTAssertTrue(problem.waitForExistence(timeout: 10), "the refusal is shown, not dropped")
        XCTAssertTrue(problem.label.hasPrefix("Finish setting up your account at apex-training.app"), problem.label)
        XCTAssertFalse(app.buttons["terms.accept"].isEnabled, "before any Accept")
        passkeyShot(app, name: "terms-age-refusal-after-set-password")
    }

    private func waitForCount(_ query: XCUIElementQuery, _ count: Int, _ message: String, file: StaticString = #filePath, line: UInt = #line) {
        let predicate = NSPredicate { object, _ in (object as? XCUIElementQuery)?.count == count }
        let result = XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: query)], timeout: 10)
        XCTAssertEqual(result, .completed, "\(message): \(query.count) ≠ \(count)", file: file, line: line)
    }

    private func passkeyShot(_ app: XCUIApplication, name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

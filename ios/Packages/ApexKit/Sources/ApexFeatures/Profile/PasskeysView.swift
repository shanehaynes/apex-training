import ApexCore
import ApexUI
import Observation
import SwiftUI

/// The calls the Passkeys screen makes (docs/specs/google-passkey-signin
/// R10). The app wires these to `AuthService` (supabase-swift's passkey API);
/// the mock (`-apexMockPasskeys`) to an in-memory list. A thrown
/// `PasskeyFailure` picks the sentence; anything else reads as `.other`.
public struct PasskeyBackend: Sendable {
    public var list: @MainActor @Sendable () async throws -> [Passkey]
    public var add: @MainActor @Sendable () async throws -> Passkey
    public var rename: @MainActor @Sendable (_ id: String, _ name: String) async throws -> Passkey
    public var remove: @MainActor @Sendable (_ id: String) async throws -> Void

    public init(
        list: @escaping @MainActor @Sendable () async throws -> [Passkey],
        add: @escaping @MainActor @Sendable () async throws -> Passkey,
        rename: @escaping @MainActor @Sendable (_ id: String, _ name: String) async throws -> Passkey,
        remove: @escaping @MainActor @Sendable (_ id: String) async throws -> Void
    ) {
        self.list = list
        self.add = add
        self.rename = rename
        self.remove = remove
    }
}

/// You → Account → Passkeys. `isEnabled` follows GoTrue's settings
/// (`passkeys_enabled`, R8): off, the row is not shown at all.
@MainActor
@Observable
public final class PasskeysModel {
    public var isEnabled: Bool
    public private(set) var passkeys: [Passkey] = []
    public private(set) var hasLoaded = false
    public private(set) var isLoading = false
    public private(set) var isAdding = false
    public private(set) var problem: String?
    private let backend: PasskeyBackend

    public init(isEnabled: Bool, backend: PasskeyBackend) {
        self.isEnabled = isEnabled
        self.backend = backend
    }

    nonisolated deinit {}

    public func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            passkeys = try await backend.list()
            hasLoaded = true
            problem = nil
        } catch {
            problem = Self.message(error, .list)
        }
    }

    public func add() async {
        guard !isAdding else { return }
        isAdding = true
        defer { isAdding = false }
        problem = nil
        do {
            let added = try await backend.add()
            passkeys.removeAll { $0.id == added.id }
            passkeys.append(added)
        } catch {
            problem = Self.message(error, .add)
        }
    }

    /// A blank name is not sent: GoTrue would store it, and the row would
    /// fall back to "Passkey" anyway.
    public func rename(_ passkey: Passkey, to name: String) async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != passkey.name else { return }
        problem = nil
        do {
            let renamed = try await backend.rename(passkey.id, trimmed)
            if let index = passkeys.firstIndex(where: { $0.id == passkey.id }) { passkeys[index] = renamed }
        } catch {
            problem = Self.message(error, .rename)
        }
    }

    public func remove(_ passkey: Passkey) async {
        problem = nil
        do {
            try await backend.remove(passkey.id)
            passkeys.removeAll { $0.id == passkey.id }
        } catch {
            problem = Self.message(error, .remove)
        }
    }

    static func message(_ error: Error, _ action: PasskeyAction) -> String? {
        PasskeyOutcome.message(for: error as? PasskeyFailure ?? .other, during: action)
    }
}

public struct PasskeysView: View {
    private let model: PasskeysModel
    @State private var renaming: Passkey?
    @State private var draftName = ""
    @State private var removing: Passkey?

    public init(model: PasskeysModel) {
        self.model = model
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.lg) {
                Hint("A passkey signs you in with Face ID or Touch ID, with nothing to type. iCloud Keychain keeps it on your other Apple devices, so it also signs in to apex-training.app in Safari or Chrome on your Mac.")
                if let problem = model.problem { InlineError(problem, identifier: "passkeys.error") }
                list
                ApexButton("Add a passkey", kind: .secondary, isLoading: model.isAdding) {
                    Task { await model.add() }
                }
                .accessibilityIdentifier("passkeys.add")
            }
            .padding(Spacing.screen)
        }
        .youScreen("Passkeys")
        .task { await model.load() }
        .refreshable { await model.load() }
        .alert("Rename passkey", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $draftName)
                .accessibilityIdentifier("passkeys.rename.field")
            Button("Save") {
                if let passkey = renaming { Task { await model.rename(passkey, to: draftName) } }
            }
            .accessibilityIdentifier("passkeys.rename.save")
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog(
            "Remove “\(removing?.displayName ?? "Passkey")”?",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            titleVisibility: .visible,
            presenting: removing
        ) { passkey in
            Button("Remove passkey", role: .destructive) { Task { await model.remove(passkey) } }
                .accessibilityIdentifier("passkeys.remove.confirm")
        } message: { _ in
            Text("It will no longer sign in to Apex. You can still sign in with your password, if you have set one, or another passkey. Your password manager keeps its copy until you delete it there.")
        }
    }

    @ViewBuilder
    private var list: some View {
        if model.passkeys.isEmpty {
            if model.hasLoaded {
                Text("No passkeys yet.")
                    .font(.apex(.display, size: TypeScale.sm, relativeTo: .callout))
                    .foregroundStyle(ApexColor.textMuted)
                    .accessibilityIdentifier("passkeys.empty")
            } else if model.isLoading {
                ProgressView().tint(ApexColor.textMuted).frame(maxWidth: .infinity)
            }
        } else {
            SettingsSection {
                ForEach(Array(model.passkeys.enumerated()), id: \.element.id) { index, passkey in
                    if index > 0 { SettingsDivider() }
                    row(passkey)
                }
            }
        }
    }

    private func row(_ passkey: Passkey) -> some View {
        HStack(spacing: Spacing.md) {
            VStack(alignment: .leading, spacing: 2) {
                Text(passkey.displayName)
                    .font(.apex(.display, size: TypeScale.base, relativeTo: .body))
                    .foregroundStyle(ApexColor.textPrimary)
                    .lineLimit(1)
                Text(Self.detail(passkey))
                    .font(.apex(.display, size: TypeScale.xs, relativeTo: .caption))
                    .foregroundStyle(ApexColor.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: Spacing.sm)
            Menu {
                Button {
                    draftName = passkey.name ?? ""
                    renaming = passkey
                } label: { Label("Rename", systemImage: ApexIcon.edit.systemName) }
                Button(role: .destructive) { removing = passkey } label: {
                    Label("Remove", systemImage: ApexIcon.trash.systemName)
                }
            } label: {
                ApexIcon.kebab.image
                    .font(.system(size: 16))
                    .foregroundStyle(ApexColor.textMuted)
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .accessibilityLabel("Passkey options: \(passkey.displayName)")
            .accessibilityIdentifier("passkeys.menu.\(passkey.id)")
        }
        .padding(.leading, Spacing.lg)
        .padding(.trailing, Spacing.xs)
        .frame(minHeight: 56)
    }

    /// "Added Sep 8, 2026 · Last used Sep 9, 2026", or "· Never used".
    static func detail(_ passkey: Passkey) -> String {
        let added = "Added " + passkey.createdAt.formatted(date: .abbreviated, time: .omitted)
        let used = passkey.lastUsedAt.map { "Last used " + $0.formatted(date: .abbreviated, time: .omitted) } ?? "Never used"
        return "\(added) · \(used)"
    }
}

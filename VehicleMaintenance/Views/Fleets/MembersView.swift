import SwiftUI

struct MembersView: View {
    @Environment(FleetModel.self) private var fleet
    @State private var showingInvite = false

    var body: some View {
        List {
            Section {
                ForEach(fleet.members) { member in
                    if fleet.isManager {
                        NavigationLink {
                            MemberDetailView(memberId: member.id ?? "")
                        } label: {
                            MemberRow(member: member, level: fleet.level(of: member), isMe: member.id == fleet.uid,
                                      email: fleet.contacts[member.id ?? ""]?.email)
                        }
                    } else {
                        MemberRow(member: member, level: fleet.level(of: member), isMe: member.id == fleet.uid)
                    }
                }
            } header: {
                Text(fleet.membersLoaded ? "Members (\(fleet.members.count))" : "Members")
            } footer: {
                Text(fleet.isManager
                     ? "Email addresses and phone numbers are only visible to managers."
                     : "Only managers can see members' email addresses and phone numbers.")
            }

            if fleet.can(.invite) {
                Section {
                    ForEach(fleet.invites) { invite in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(invite.email)
                                Text("Invited as \(invite.level.displayName.lowercased())")
                                    .font(.caption)
                                    .foregroundStyle(Color.secondary)
                            }
                            Spacer()
                            ShareLink(item: InviteMessage.text(for: invite)) {
                                Image(systemName: "square.and.arrow.up")
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Share invite")
                        }
                        .swipeActions {
                            Button("Revoke", role: .destructive) { fleet.revoke(invite) }
                        }
                    }
                    Button {
                        showingInvite = true
                    } label: {
                        Label("Invite Someone", systemImage: "person.badge.plus")
                    }
                } header: {
                    Text("Pending Invites")
                } footer: {
                    Text("People join by creating an account with the invited email address. Swipe left on an invite to revoke it.")
                }
            }
        }
        .navigationTitle("Members")
        .onAppear { fleet.watchMemberList(true) }
        .onDisappear { fleet.watchMemberList(false) }
        .sheet(isPresented: $showingInvite) {
            InviteFormView()
        }
    }
}

struct MemberRow: View {
    let member: Member
    let level: AccessLevel
    var isMe = false
    /// Only passed in for managers.
    var email: String?

    var body: some View {
        HStack {
            Image(systemName: level.symbolName)
                .foregroundStyle(member.role == .manager ? Color.ink : .secondary)
                .frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(member.displayName + (isMe ? " (you)" : ""))
                if let email {
                    Text(email).font(.caption).foregroundStyle(Color.secondary)
                }
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                Text(level.displayName)
                    .font(.caption.weight(.medium))
                if level.hasSwitches, member.can?.isEmpty == false {
                    Text("Customized").font(.caption2)
                }
            }
            .foregroundStyle(Color.secondary)
        }
    }
}

struct MemberDetailView: View {
    let memberId: String

    @Environment(FleetModel.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    @State private var errorMessage: String?
    @State private var confirmingRemove = false
    @State private var confirmingOwner = false

    var body: some View {
        if let member = fleet.member(memberId) {
            Form {
                Section {
                    LabeledContent("Name", value: member.displayName)
                    if let contact = fleet.contacts[memberId] {
                        LabeledContent("Email", value: contact.email)
                        if !contact.phone.isEmpty {
                            LabeledContent("Phone") {
                                if let url = URL(string: "tel:\(contact.phone.filter { $0.isNumber || $0 == "+" })") {
                                    Link(contact.phone, destination: url)
                                } else {
                                    Text(contact.phone)
                                }
                            }
                        }
                    }
                } footer: {
                    Text("Email and phone are only visible to managers.")
                }

                roleSection(member)
                if fleet.isOwner, fleet.level(of: member).hasSwitches { abilitiesSection(member) }

                if member.role == .driver {
                    Section {
                        Toggle("Can See All Vehicles", isOn: Binding(
                            get: { member.seesAllVehicles },
                            set: { fleet.setSeesAllVehicles($0, for: member) }
                        ))
                        if !member.seesAllVehicles {
                            ForEach(fleet.sortedVehicles) { vehicle in
                                let assigned = vehicle.assignedUids.contains(memberId)
                                Button {
                                    if let vehicleId = vehicle.id {
                                        fleet.setAssigned(!assigned, member: memberId, vehicle: vehicleId)
                                    }
                                } label: {
                                    HStack {
                                        Text(vehicle.displayName).foregroundStyle(Color.primary)
                                        Spacer()
                                        Image(systemName: assigned ? "checkmark.circle.fill" : "circle")
                                            .foregroundStyle(assigned ? Color.brand : .secondary)
                                    }
                                }
                            }
                        }
                    } header: {
                        Text("Vehicle Access")
                    } footer: {
                        Text(member.seesAllVehicles
                             ? "Turn off to choose which vehicles \(member.displayName) can see."
                             : "\(member.displayName) only sees the checked vehicles.")
                    }
                }

                if member.role == .driver && member.level != .viewer || fleet.vehicles.contains(where: { $0.contentsEditorUid == memberId }),
                   !fleet.sortedVehicles.isEmpty {
                    Section {
                        ForEach(fleet.sortedVehicles) { vehicle in
                            let isLead = vehicle.contentsEditorUid == memberId
                            Button {
                                if let vehicleId = vehicle.id {
                                    fleet.setTruckLead(isLead ? nil : memberId, vehicle: vehicleId)
                                }
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(vehicle.displayName).foregroundStyle(Color.primary)
                                        if !isLead, vehicle.contentsEditorUid != nil, let other = fleet.truckLeadName(of: vehicle) {
                                            Text("Lead now: \(other)").font(.caption).foregroundStyle(.secondary)
                                        }
                                    }
                                    Spacer()
                                    Image(systemName: isLead ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(isLead ? Color.brand : .secondary)
                                }
                            }
                        }
                    } header: {
                        Text("Truck Lead For")
                    } footer: {
                        Text("The truck lead keeps the truck's list of what's on it up to date. Each truck has one lead; checking a truck replaces its current lead.")
                    }
                }

                if let errorMessage {
                    Section { Text(errorMessage).foregroundStyle(.red) }
                }

                if memberId != fleet.uid, fleet.canRemove(member) {
                    Section {
                        Button("Remove from Fleet", role: .destructive) { confirmingRemove = true }
                    } footer: {
                        Text("Their past checklists and reports stay in the fleet's records.")
                    }
                }
            }
            .navigationTitle(member.displayName)
            .confirmationDialog("Make \(member.displayName) an owner?", isPresented: $confirmingOwner, titleVisibility: .visible) {
                Button("Make Owner") { setLevel(.owner, for: member) }
            } message: {
                Text("They'll be able to do everything you can, including changing your role, removing you and deleting records for good.")
            }
            .confirmationDialog("Remove \(member.displayName) from the fleet?", isPresented: $confirmingRemove,
                                titleVisibility: .visible) {
                Button("Remove", role: .destructive) {
                    do {
                        try fleet.remove(member)
                        dismiss()
                    } catch {
                        errorMessage = error.localizedDescription
                    }
                }
            }
        } else {
            ContentUnavailableView("Member Not Found", systemImage: "person.slash")
        }
    }

    private func setLevel(_ level: AccessLevel, for member: Member) {
        do {
            try fleet.setLevel(level, for: member)
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func roleSection(_ member: Member) -> some View {
        let level = fleet.level(of: member)
        return Section {
            if fleet.isOwner {
                Picker("Role", selection: Binding(
                    get: { level },
                    set: { if $0 == .owner { confirmingOwner = true } else { setLevel($0, for: member) } }
                )) {
                    ForEach(AccessLevel.allCases) { Text($0.displayName).tag($0) }
                }
            } else {
                LabeledContent("Role", value: level.displayName)
            }
        } footer: {
            Text(level.summary + (fleet.isOwner ? "" : " Only an owner can change roles."))
        }
    }

    private func abilitiesSection(_ member: Member) -> some View {
        Section {
            ForEach(Ability.allCases) { ability in
                Toggle(isOn: Binding(
                    get: { member.allows(ability) },
                    set: { fleet.setAbility(ability, $0, for: member) }
                )) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(ability.title)
                        if let note = ability.note {
                            Text(note).font(.caption).foregroundStyle(Color.secondary)
                        }
                    }
                }
            }
            if member.can?.isEmpty == false {
                Button("Reset to Usual for a \(member.level.displayName)") { fleet.resetAbilities(of: member) }
            }
        } header: {
            Text("What \(member.displayName) Can Do")
        } footer: {
            Text("Everyone but viewers can always do checklists and report problems. Changes reach their phone the next time it has signal.")
        }
    }
}

enum InviteMessage {
    static func text(for invite: Invite) -> String {
        """
        You've been invited to join "\(invite.fleetName)" as a \(invite.level.displayName.lowercased()) in the Jabroni Jalopies app.

        1. Install the Jabroni Jalopies app.
        2. Create an account with this email address: \(invite.email)
        3. Confirm your email, then tap Join.
        """
    }
}

struct InviteFormView: View {
    @Environment(FleetModel.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var level: AccessLevel = .driver
    @State private var sentInvite: Invite?
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Form {
                if let sentInvite {
                    Section {
                        Label("Invite created for \(sentInvite.email)", systemImage: "checkmark.circle.fill")
                            .foregroundStyle(.green)
                        Text("Send them the instructions so they know to install the app and sign up with that email.")
                            .font(.subheadline)
                        ShareLink(item: InviteMessage.text(for: sentInvite)) {
                            Label("Send Instructions", systemImage: "square.and.arrow.up")
                        }
                    }
                } else {
                    Section {
                        TextField("Email address", text: $email)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Picker("Role", selection: $level) {
                            ForEach(fleet.invitableLevels) { Text($0.displayName).tag($0) }
                        }
                    } footer: {
                        Text("\(level.summary)\n\nNew members can see every vehicle by default. You can limit what drivers see from their member page.")
                    }
                    if let errorMessage {
                        Text(errorMessage).foregroundStyle(.red)
                    }
                }
            }
            .navigationTitle("Invite")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(sentInvite == nil ? "Cancel" : "Done") { dismiss() }
                }
                if sentInvite == nil {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Invite") {
                            do {
                                sentInvite = try fleet.invite(email: email, level: level)
                            } catch {
                                errorMessage = error.localizedDescription
                            }
                        }
                        .disabled(email.trimmed.isEmpty)
                            .tint(.brand)
                    }
                }
            }
        }
    }
}

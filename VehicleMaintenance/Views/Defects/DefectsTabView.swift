import SwiftUI

/// Everything that needs attention: open defects across the fleet and, for
/// managers, driver-logged services waiting for sign-off.
struct DefectsTabView: View {
    @Environment(FleetModel.self) private var fleet
    @State private var reviewing: (vehicle: Vehicle, record: ServiceRecord)?
    @State private var showingReview = false
    @State private var expanded = ExpandedGroups()
    @AppStorage(Jokes.preferenceKey) private var showsJokes = true

    var body: some View {
        NavigationStack {
            List {
                // What this person can move along comes first.
                if approves { approvalSections }
                let demoEmpty = DemoConfig.screen == "nodefects"
                let groups = demoEmpty ? [] : defectGroups
                if groups.isEmpty {
                    Section("Open Defects") {
                        Label("No open defects", systemImage: "checkmark.circle")
                            .foregroundStyle(Color.secondary)
                    }
                    if showsJokes, fleet.hasNoOpenDefects || demoEmpty {
                        Section("Joke of the Day") {
                            Label(Jokes.ofTheDay(), systemImage: "face.smiling")
                        }
                    }
                }
                ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
                    Section {
                        TruckGroupHeader(name: group.name, summary: group.summary,
                                         symbol: group.symbolName, color: group.color,
                                         isExpanded: expanded.binding(group.id, in: $expanded))
                        if expanded.open.contains(group.id) {
                            ForEach(group.entries) { entry in
                                NavigationLink {
                                    DefectDetailView(owner: entry.owner, defectId: entry.defect.id ?? "")
                                } label: {
                                    DefectRow(defect: entry.defect, context: entry.equipmentName)
                                }
                            }
                        }
                    } header: {
                        if index == 0 { Text("Open Defects") }
                    } footer: {
                        if index == groups.count - 1 {
                            Text("Tap a truck to see its problems. \(fleet.can(.closeProblems) ? "Close them once they're repaired." : "A manager or mechanic closes defects once they're repaired.")")
                        }
                    }
                }

                if !approves { approvalSections }
            }
            .readableWidth()
            .navigationTitle("Defects")
            .expandGroupsForScreenshots(defectGroups.map(\.id), $expanded)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    ExpandAllButton(ids: defectGroups.map(\.id), groups: $expanded)
                }
            }
            .syncStatusBanner()
            .sheet(isPresented: $showingReview) {
                if let reviewing {
                    ServiceReviewView(vehicle: reviewing.vehicle, record: reviewing.record)
                }
            }
        }
    }
}

extension DefectsTabView {
    private var approves: Bool { fleet.can(.approve) || fleet.can(.editEquipment) }

    /// Rope length changes and driver-logged services waiting for approval.
    @ViewBuilder
    private var approvalSections: some View {
        let ropeChanges = fleet.allPendingLengthChanges
        if !ropeChanges.isEmpty {
            Section {
                ForEach(ropeChanges, id: \.change.id) { entry in
                    NavigationLink {
                        EquipmentDetailView(equipmentId: entry.equipment.id ?? "")
                    } label: {
                        LengthChangeRow(change: entry.change, ropeName: fleet.context(for: .equipment(entry.equipment.id ?? "")))
                    }
                }
            } header: {
                Text(fleet.can(.editEquipment) ? "Needs Your Approval: Rope Lengths" : "Rope Length Changes Awaiting Approval")
            }
        }

        let receipts = fleet.receiptsToReview
        if !receipts.isEmpty {
            Section("Needs Your Approval: Receipts") {
                ForEach(receipts, id: \.receipt.id) { entry in
                    NavigationLink {
                        ReceiptDetailView(vehicleId: entry.vehicle.id ?? "", receiptId: entry.receipt.id ?? "")
                    } label: {
                        ReceiptRow(receipt: entry.receipt, vehicleName: entry.vehicle.displayName)
                    }
                }
            }
        }

        let pending = fleet.allPendingServices
        if !pending.isEmpty {
            Section {
                ForEach(pending, id: \.record.id) { entry in
                    Button {
                        if fleet.can(.approve) {
                            reviewing = entry
                            showingReview = true
                        }
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(entry.vehicle.displayName).font(.caption.weight(.semibold)).foregroundStyle(Color.secondary)
                            ServiceRecordRow(record: entry.record, cost: nil, showsReviewHint: fleet.can(.approve), unit: entry.vehicle.unit)
                        }
                    }
                    .disabled(!fleet.can(.approve))
                }
            } header: {
                Text(fleet.can(.approve) ? "Needs Your Approval: Services" : "Services Awaiting Sign-Off")
            }
        }
    }

    /// Open defects grouped by truck. A saw's or rope's defects go with the truck it's on.
    struct DefectGroup: Identifiable {
        struct Entry: Identifiable {
            let owner: DefectOwner
            let defect: Defect
            /// The saw or rope's name; nil for the truck's own defects.
            let equipmentName: String?
            var id: String { "\(owner)-\(defect.id ?? "")" }
        }

        let id: String
        let name: String
        var entries: [Entry] = []

        var counts: DefectCounts { DefectCounts(entries.map(\.defect)) }
        var summary: String { counts.summary }
        var symbolName: String {
            let counts = self.counts
            return counts.unsafe > 0 ? "exclamationmark.octagon.fill" : counts.flagged > 0 ? "exclamationmark.triangle.fill" : "clock"
        }
        var color: Color {
            let counts = self.counts
            return counts.unsafe > 0 ? .red : counts.flagged > 0 ? .warning : .secondary
        }
    }

    var defectGroups: [DefectGroup] {
        var groups: [String: DefectGroup] = [:]
        var order: [String] = []
        for entry in fleet.allOpenDefects {
            let truckId: String
            var equipmentName: String?
            switch entry.owner {
            case .vehicle(let id):
                truckId = id
            case .equipment(let id):
                let item = fleet.equipment(id)
                truckId = item.flatMap { fleet.vehicle($0.vehicleId)?.id } ?? "none"
                equipmentName = item?.displayName ?? "Equipment"
            }
            if groups[truckId] == nil {
                let name = truckId == "none" ? "Not on a truck" : fleet.vehicle(truckId)?.displayName ?? "Vehicle"
                groups[truckId] = DefectGroup(id: truckId, name: name)
                order.append(truckId)
            }
            groups[truckId]?.entries.append(.init(owner: entry.owner, defect: entry.defect, equipmentName: equipmentName))
        }
        // Trucks with unsafe problems first, then the most problems, then by name.
        return order.compactMap { groups[$0] }.sorted { lhs, rhs in
            let left = lhs.counts, right = rhs.counts
            if (left.unsafe > 0) != (right.unsafe > 0) { return left.unsafe > 0 }
            if left.flagged != right.flagged { return left.flagged > right.flagged }
            return lhs.name.localizedStandardCompare(rhs.name) == .orderedAscending
        }
    }
}

struct DefectRow: View {
    let defect: Defect
    var context: String?
    var unsynced = false

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: defect.unsafe ? "exclamationmark.octagon.fill" : defect.isMinor ? "clock" : "exclamationmark.triangle.fill")
                .foregroundStyle(defect.status == .closed || defect.isMinor ? Color.secondary : defect.unsafe ? Color.red : Color.warning)
                .frame(width: 28)
            VStack(alignment: .leading, spacing: 3) {
                if let context {
                    Text(context).font(.caption.weight(.semibold)).foregroundStyle(Color.secondary)
                }
                Text(defect.title).foregroundStyle(Color.primary)
                if !defect.details.isEmpty {
                    Text(defect.details).font(.subheadline).foregroundStyle(Color.secondary).lineLimit(2)
                }
                HStack(spacing: 6) {
                    Text("\(defect.reportedByName) · \(defect.reportedAt.formatted(.relative(presentation: .named)))")
                    if !defect.photos.isEmpty {
                        Label("\(defect.photos.count)", systemImage: "camera").labelStyle(.tight)
                    }
                }
                .font(.caption)
                .foregroundStyle(Color.secondary)
                if defect.isOpen, let progress = defect.inProgress {
                    InProgressLabel(progress: progress)
                }
                if unsynced {
                    Label("Waiting to sync", systemImage: "arrow.triangle.2.circlepath").labelStyle(.tight)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.blue)
                }
            }
            Spacer(minLength: 4)
            DefectStatusBadge(defect: defect)
        }
        .padding(.vertical, 2)
    }
}

struct DefectHistoryView: View {
    let owner: DefectOwner
    let defects: [Defect]

    var body: some View {
        List(defects.filter { $0.status == .closed }) { defect in
            NavigationLink {
                DefectDetailView(owner: owner, defectId: defect.id ?? "")
            } label: {
                DefectRow(defect: defect)
            }
        }
        .navigationTitle("Closed Defects")
    }
}

import Foundation

/// Looks VINs up in the US government's free vehicle database (NHTSA vPIC). Only the VIN is sent.
enum VINLookup {
    static func details(for vin: String) async throws -> VINDetails {
        guard VIN.isWellFormed(vin),
              let url = URL(string: "https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/\(vin)?format=json") else {
            throw AppError("A VIN has 17 letters and numbers, and never uses I, O or Q.")
        }
        let data: Data
        do {
            let (body, response) = try await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: 20))
            guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                throw AppError("The VIN database isn't answering right now. Try again later, or fill in the details yourself.")
            }
            data = body
        } catch let error as AppError {
            throw error
        } catch {
            try Task.checkCancellation()
            throw AppError("Couldn't reach the VIN database. You can save now and look the VIN up later from Edit Vehicle.")
        }
        guard let details = try parse(data, vin: vin) else {
            throw AppError("The VIN database doesn't recognise this VIN. Check it for typos, or fill in the details yourself.")
        }
        return details
    }

    static func parse(_ data: Data, vin: String) throws -> VINDetails? {
        guard let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let result = (body["Results"] as? [[String: Any]])?.first else {
            throw AppError("The VIN database sent an answer the app couldn't read. Try again later.")
        }
        return VINDetails(vin: vin, result: result.compactMapValues { $0 as? String })
    }
}

import Foundation
import Network

/// Minimal loopback-only HTTP/1.1 server. It accepts small JSON POSTs from the
/// IINA plugin on /start, /update and /end. No third-party dependencies.
final class ProgressHTTPServer {
    typealias Handler = (_ route: String, _ payload: ProgressPayload) -> Void

    private let port: UInt16
    private let handler: Handler
    private let queue = DispatchQueue(label: "com.fair.hymt.progress.http", qos: .utility)
    private var listener: NWListener?
    private var connections: [NWConnection] = []

    init(port: UInt16 = 9934, handler: @escaping Handler) {
        self.port = port
        self.handler = handler
    }

    func start() {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = NWEndpoint.hostPort(
            host: .ipv4(.loopback),
            port: NWEndpoint.Port(rawValue: port)!
        )
        do {
            listener = try NWListener(using: parameters)
        } catch {
            NSLog("Hy-MT3 bridge: cannot listen on %d: %@", port, String(describing: error))
            return
        }
        listener?.newConnectionHandler = { [weak self] connection in
            guard let self else { return }
            self.connections.append(connection)
            self.read(connection, buffer: Data())
        }
        listener?.start(queue: queue)
    }

    func stop() {
        listener?.cancel()
        listener = nil
        connections.forEach { $0.cancel() }
        connections.removeAll()
    }

    private func remove(_ connection: NWConnection) {
        connections.removeAll { $0 === connection }
    }

    private func read(_ connection: NWConnection, buffer: Data) {
        connection.start(queue: queue)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, isComplete, error in
            guard let self else { return }
            var next = buffer
            if let data { next.append(data) }

            if let headerEnd = next.range(of: Data("\r\n\r\n".utf8)) {
                let header = String(decoding: next[..<headerEnd.lowerBound], as: UTF8.self)
                let bodyStart = headerEnd.upperBound
                let length = Self.contentLength(from: header)
                if next.count >= bodyStart + length {
                    let body = next[bodyStart ..< (bodyStart + length)]
                    let route = Self.route(from: header)
                    let payload = (try? JSONDecoder().decode(ProgressPayload.self, from: body)) ?? ProgressPayload()
                    self.handler(route, payload)
                    self.respond(connection, json: "{\"ok\":true}")
                    return
                }
            }

            if isComplete || error != nil {
                connection.cancel()
                self.remove(connection)
                return
            }
            self.read(connection, buffer: next)
        }
    }

    private func respond(_ connection: NWConnection, json: String) {
        let body = Data(json.utf8)
        let response = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        var data = Data(response.utf8)
        data.append(body)
        connection.send(content: data, completion: .contentProcessed { [weak self] _ in
            connection.cancel()
            self?.remove(connection)
        })
    }

    private static func route(from header: String) -> String {
        let firstLine = header.split(separator: "\r\n", maxSplits: 1).first ?? ""
        let parts = firstLine.split(separator: " ")
        return parts.count >= 2 ? String(parts[1]) : ""
    }

    private static func contentLength(from header: String) -> Int {
        for line in header.split(separator: "\r\n") {
            let parts = line.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            if parts.count == 2,
               parts[0].lowercased() == "content-length",
               let value = Int(parts[1].trimmingCharacters(in: .whitespaces)) {
                return max(0, value)
            }
        }
        return 0
    }
}

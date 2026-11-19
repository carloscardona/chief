import AppKit
import UserNotifications

/// Chief's notices as Mac notifications. Approvals get Approve and Decline buttons on the banner.
final class Notifications: NSObject, UNUserNotificationCenterDelegate {
    private let center = UNUserNotificationCenter.current()
    /// Opens the window at a path like "/?approvals".
    var open: ((String?) -> Void)?
    private(set) var allowed = false

    func setup(_ done: @escaping (Bool) -> Void) {
        center.delegate = self
        let approve = UNNotificationAction(identifier: "approve", title: "Approve", options: [])
        let decline = UNNotificationAction(identifier: "decline", title: "Decline", options: [.destructive])
        center.setNotificationCategories([
            UNNotificationCategory(identifier: "approval", actions: [approve, decline], intentIdentifiers: [], options: []),
        ])
        center.requestAuthorization(options: [.alert, .sound, .badge]) { [weak self] ok, _ in
            DispatchQueue.main.async {
                self?.allowed = ok
                done(ok)
            }
        }
    }

    func show(_ n: Notice) {
        guard allowed, n.desktop != false else { return }
        let c = UNMutableNotificationContent()
        c.title = n.title
        c.body = n.body
        c.sound = .default
        var info: [String: String] = [:]
        if let u = n.url { info["url"] = u }
        if let id = n.approvalId {
            info["approvalId"] = id
            c.categoryIdentifier = "approval"
        }
        c.userInfo = info
        center.add(UNNotificationRequest(identifier: n.approvalId ?? UUID().uuidString, content: c, trigger: nil))
    }

    /// An approval was answered somewhere else (app, phone, menu): its banner can go.
    func clear(approvalIds: [String]) {
        guard !approvalIds.isEmpty else { return }
        center.removeDeliveredNotifications(withIdentifiers: approvalIds)
    }

    // Show banners even while Chief's window is in front.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .sound, .list])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        let url = info["url"] as? String
        if let id = info["approvalId"] as? String, response.actionIdentifier == "approve" || response.actionIdentifier == "decline" {
            API.post("approvals/\(id)", ["decision": response.actionIdentifier == "approve" ? "approve" : "deny"]) { [weak self] _, code in
                // Already answered elsewhere, or expired: show it in the app instead.
                if code != 200 { self?.open?(url ?? "/?approvals") }
            }
        } else {
            DispatchQueue.main.async { self.open?(url) }
        }
        done()
    }
}

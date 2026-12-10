import { redirect } from "next/navigation";

// Short link printed as a QR code on each device's screen: /d/<device id>.
// Opens the dashboard on that device (login first if needed, see proxy.js).
export default async function DeviceShortLink({ params }) {
  const { id } = await params;
  const deviceId = String(id || "").trim().slice(0, 80);
  redirect(deviceId ? `/?device=${encodeURIComponent(deviceId)}` : "/");
}

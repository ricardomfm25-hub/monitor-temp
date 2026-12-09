import test from "node:test";
import assert from "node:assert/strict";
import { buildWeeklyReports, groupRecipients, summarizeDevice } from "../src/core/weekly-report.mjs";

const since = "2026-12-02T10:00:00Z";
const until = "2026-12-09T10:00:00Z";

const devices = [
  { device_id: "A", name: "Câmara A", location: "Loja 1", status: "ONLINE", last_seen: "2026-12-09T09:59:00Z", config: { send_interval_s: 60, temp_low_c: 2, temp_high_c: 8, hum_low: 40, hum_high: 80 } },
  { device_id: "B", name: "<script>x</script>", location: "Loja 2", status: "OFFLINE", last_seen: "2026-09-07T23:17:00Z", config: { send_interval_s: 60 } },
];
const daily = [
  { device_id: "A", day: "2026-12-03", readings: 1440, temp_min: 3, temp_max: 9, temp_avg: 5, hum_min: 50, hum_max: 70, hum_avg: 60, out_of_range: 144 },
  { device_id: "A", day: "2026-12-04", readings: 1440, temp_min: 2.5, temp_max: 7, temp_avg: 4, hum_min: 45, hum_max: 75, hum_avg: 62, out_of_range: 0 },
];
const alerts = [
  { device_id: "A", type: "temperature", event: "triggered", total: 2 },
  { device_id: "A", type: "temperature", event: "resolved", total: 2 },
  { device_id: "B", type: "offline", event: "triggered", total: 1 },
];

test("recipients are grouped per e-mail and only get their own devices", () => {
  const groups = groupRecipients([
    { email: "Ana@x.pt", device_id: "A", name: "Ana", is_active: true },
    { email: "ana@x.pt", device_id: "B", is_active: true },
    { email: "rui@y.pt", device_id: "B", is_active: true },
    { email: "off@y.pt", device_id: "A", is_active: false },
    { email: "invalid", device_id: "A", is_active: true },
  ]);
  assert.deepEqual(groups.map((g) => [g.email, g.deviceIds]), [["ana@x.pt", ["A", "B"]], ["rui@y.pt", ["B"]]]);

  const { reports } = buildWeeklyReports({ recipients: groups, devices, daily, alerts, since, until });
  const rui = reports.find((r) => r.to[0].email === "rui@y.pt");
  assert.deepEqual(rui.deviceIds, ["B"]);
  assert.ok(!rui.html.includes("Câmara A"), "rui must not see device A");
});

test("whole-week aggregates come from all days, weighted by readings", () => {
  const s = summarizeDevice(devices[0], daily, alerts, { since, until });
  assert.equal(s.readings, 2880);
  assert.equal(s.tempMin, 2.5);
  assert.equal(s.tempMax, 9);
  assert.equal(s.tempAvg, 4.5);
  assert.equal(s.outOfRangeShare, 0.05);
  assert.equal(s.alerts.temperature, 2);
  assert.equal(s.offline, false);
  assert.ok(Math.abs(s.coverage - 2880 / 10080) < 1e-9);
});

test("offline device without data is reported first and in the subject, HTML escaped", () => {
  const { reports } = buildWeeklyReports({
    recipients: [{ email: "ana@x.pt", name: "Ana", deviceIds: ["A", "B"] }],
    devices, daily, alerts, since, until,
  });
  const [report] = reports;
  assert.match(report.subject, /1 equipamento\(s\) sem comunicação/);
  assert.equal(report.deviceIds[0], "B");
  assert.ok(report.html.includes("Sem leituras nesta semana."));
  assert.ok(!report.html.includes("<script>"));
  assert.ok(report.html.includes("&lt;script&gt;"));
});

test("recipient whose devices no longer exist is skipped, not sent an empty report", () => {
  const { reports, skipped } = buildWeeklyReports({
    recipients: [{ email: "x@y.pt", deviceIds: ["GONE"] }], devices, daily, alerts, since, until,
  });
  assert.equal(reports.length, 0);
  assert.deepEqual(skipped, [{ reason: "no_known_devices" }]);
});

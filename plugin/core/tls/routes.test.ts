// The reporter route allowlist the TLS helper forwards from and the server's gate matches against (#668, #948).
import { describe, expect, test } from "claude-code/testing";
import { REPORTER_ROUTES, reporterTarget } from "./routes.mjs";

describe("routes.mjs: the reporter routes and nothing else", () => {
  test("every allowed route is forwarded with its own method and fixed parts", () => {
    for (const [method, template] of REPORTER_ROUTES) {
      const url = template.replaceAll(":id", "x1");
      expect(reporterTarget(method, url), `${method} ${url}`).toEqual({ method, path: url });
    }
  });

  test("rebuilds the target: lowercased fixed parts, the person's ids, trailing slashes dropped, a plain query kept", () => {
    expect(reporterTarget("POST", "/api/fleet/report")).toEqual({ method: "POST", path: "/api/fleet/report" });
    expect(reporterTarget("POST", "/API/Fleet/Report//")).toEqual({ method: "POST", path: "/api/fleet/report" });
    expect(reporterTarget("GET", "/api/fleet/sessions/Ab%20c-1/asks/a1/answer?wait=25")).toEqual({ method: "GET", path: "/api/fleet/sessions/Ab%20c-1/asks/a1/answer?wait=25" });
    expect(reporterTarget("PUT", "/api/fleet/sessions/s1/diffs/d.1")).toEqual({ method: "PUT", path: "/api/fleet/sessions/s1/diffs/d.1" });
  });

  test("a group channel id is one segment only when its colon is escaped (#1489)", () => {
    expect(reporterTarget("GET", "/api/fleet/sessions/s1/chat/channels/gch%3A2/messages")).toEqual({ method: "GET", path: "/api/fleet/sessions/s1/chat/channels/gch%3A2/messages" });
    expect(reporterTarget("POST", "/api/fleet/sessions/s1/chat/channels/gch%3A2/messages")).toEqual({ method: "POST", path: "/api/fleet/sessions/s1/chat/channels/gch%3A2/messages" });
    expect(reporterTarget("GET", "/api/fleet/sessions/s1/chat/channels/gch:2/messages")).toBeNull();
  });

  test("lets a reporter read a channel it was called into (#1034) and answer in it (#1065), by GET and POST only", () => {
    expect(reporterTarget("GET", "/api/fleet/sessions/s1/chat/channels/group/messages?before=cur_9%3D")).toEqual({ method: "GET", path: "/api/fleet/sessions/s1/chat/channels/group/messages?before=cur_9%3D" });
    expect(reporterTarget("POST", "/api/fleet/sessions/s1/chat/channels/group/messages")).toEqual({ method: "POST", path: "/api/fleet/sessions/s1/chat/channels/group/messages" });
    expect(reporterTarget("DELETE", "/api/fleet/sessions/s1/chat/channels/group/messages")).toBeNull();
    expect(reporterTarget("PUT", "/api/fleet/sessions/s1/chat/channels/group/messages")).toBeNull();
    expect(reporterTarget("GET", "/api/fleet/sessions/s1/chat/channels/../messages")).toBeNull();
    expect(reporterTarget("GET", "/api/fleet/sessions/s1/chat/channels/group")).toBeNull();
  });

  test("lets a reporter answer in a conversation it is in (#1299) by POST only: reading one is a person's, never a reporter's", () => {
    expect(reporterTarget("POST", "/api/fleet/sessions/s1/chat/conversations/cnv_ab12/messages")).toEqual({ method: "POST", path: "/api/fleet/sessions/s1/chat/conversations/cnv_ab12/messages" });
    expect(reporterTarget("GET", "/api/fleet/sessions/s1/chat/conversations/cnv_ab12/messages")).toBeNull();
    expect(reporterTarget("DELETE", "/api/fleet/sessions/s1/chat/conversations/cnv_ab12/messages")).toBeNull();
    expect(reporterTarget("POST", "/api/fleet/sessions/s1/chat/conversations/../messages")).toBeNull();
    expect(reporterTarget("POST", "/api/fleet/sessions/s1/chat/conversations")).toBeNull();
  });

  test("lets a reporter list the channels (#1035) by GET only: opening one is a person's, never a reporter's", () => {
    expect(reporterTarget("GET", "/api/fleet/sessions/s1/chat/channels")).toEqual({ method: "GET", path: "/api/fleet/sessions/s1/chat/channels" });
    expect(reporterTarget("GET", "/api/fleet/sessions/s1/chat/channels/")).toEqual({ method: "GET", path: "/api/fleet/sessions/s1/chat/channels" });
    expect(reporterTarget("GET", "/api/fleet/sessions/s1/chat/channels/issue-1035/messages")).toEqual({ method: "GET", path: "/api/fleet/sessions/s1/chat/channels/issue-1035/messages" });
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect(reporterTarget(method, "/api/fleet/sessions/s1/chat/channels")).toBeNull();
    expect(reporterTarget("GET", "/api/fleet/sessions/s1/chat/channels/../x")).toBeNull();
  });

  test("lets a reporter use the brain's request routes (#1404) by their own methods only, and clear a flag by DELETE", () => {
    const base = "/api/fleet/sessions/s1/brain";
    for (const [m, u] of [
      ["GET", `${base}/requests`],
      ["GET", `${base}/requests/rq1`],
      ["POST", `${base}/requests`],
      ["POST", `${base}/requests/rq1/decide`],
      ["POST", `${base}/requests/rq1/withdraw`],
      ["DELETE", `${base}/memories/m1/flag`],
    ]) expect(reporterTarget(m, u), `${m} ${u}`).toEqual({ method: m, path: u });
    for (const [m, u] of [
      ["PUT", `${base}/requests`],
      ["DELETE", `${base}/requests/rq1`],
      ["GET", `${base}/requests/rq1/decide`],
      ["PUT", `${base}/requests/rq1/withdraw`],
      ["POST", `${base}/requests/../decide`],
      ["POST", `${base}/requests/a%2Fb/decide`],
      ["GET", `${base}/memories/m1/flag`],
      ["PUT", `${base}/memories/m1/flag`],
    ]) expect(reporterTarget(m, u), `${m} ${u}`).toBeNull();
  });

  test("lets a reporter use the reviewer's routes (#1407) by their own methods only", () => {
    const base = "/api/fleet/sessions/s1/brain/review";
    for (const [m, u] of [
      ["GET", `${base}/queue`],
      ["GET", `${base}/queue?limit=20`],
      ["POST", `${base}/proposals`],
      ["DELETE", `${base}/run`],
    ]) expect(reporterTarget(m, u), `${m} ${u}`).toEqual({ method: m, path: u });
    for (const [m, u] of [
      ["POST", `${base}/queue`],
      ["GET", `${base}/proposals`],
      ["PUT", `${base}/proposals`],
      ["POST", `${base}/run`],
      ["GET", `${base}/run`],
      ["GET", `${base}/queue/../x`],
      ["GET", `${base}/queue?limit=2 0`],
      ["POST", `${base}/proposals/p1`],
    ]) expect(reporterTarget(m, u), `${m} ${u}`).toBeNull();
  });

  test("says no to another route, method, address form, or an id that could change where the request goes", () => {
    for (const [m, u] of [
      ["GET", "/api/fleet/ping"],
      ["GET", "/api/fleet/report"],
      ["DELETE", "/api/fleet/report"],
      ["POST", "/api/reporter/renew"],
      ["POST", "/api/admin/people"],
      ["POST", "//evil.example/api/fleet/report"],
      ["POST", "http://evil.example/api/fleet/report"],
      ["POST", "*"],
      ["POST", "/api//fleet/report"],
      ["POST", "/api/fleet/report/x"],
      ["GET", "/api/fleet/sessions//peers"],
      ["GET", "/api/fleet/sessions/../peers"],
      ["GET", "/api/fleet/sessions/./peers"],
      ["GET", "/api/fleet/sessions/%2e%2E/peers"],
      ["GET", "/api/fleet/sessions/a%2Fb/peers"],
      ["GET", "/api/fleet/sessions/a%5cb/peers"],
      ["GET", "/api/fleet/sessions/a\\b/peers"],
      ["GET", "/api/fleet/sessions/a b/peers"],
      ["GET", "/api/fleet/sessions/%E0%A4%A/peers"],
      ["GET", "/api/fleet/sessions/s1/peers?a=b#frag"],
      ["GET", "/api/fleet/sessions/s1/peers?a=\r\nHost: x"],
      [undefined, "/api/fleet/report"],
      ["POST", undefined],
    ] as Array<[string | undefined, string | undefined]>) expect(reporterTarget(m, u), `${m} ${u}`).toBeNull();
  });
});

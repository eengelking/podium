import { Panel, Section } from "./Page";

export function ReportingTab() {
  return (
    <Section id="admin-sec-h" title="What protects this">
      <Panel>
        <ul className="plain">
          <li>Tokens are stored hashed. Podium cannot show one again.</li>
          <li>A reporter connects with its client certificate. Podium decides who a report is from by the person the certificate was made for, not by the name in it.</li>
          <li>Revoking takes effect on the next report.</li>
          <li>Wrong guesses at the admin secret are limited and logged in the Admin log.</li>
          <li>Reporters connect over TLS on their own port. The console is served over HTTP, so put a proxy in front of it for HTTPS.</li>
        </ul>
      </Panel>
    </Section>
  );
}

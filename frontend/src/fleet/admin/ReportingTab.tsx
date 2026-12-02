import { Panel, Section } from "./Page";

export function ReportingTab() {
  return (
    <Section id="admin-sec-h" title="What protects this">
      <Panel>
        <ul className="plain">
          <li>Tokens are stored hashed. Podium cannot show one again.</li>
          <li>Podium decides who a report is from by its token, not by the name in it.</li>
          <li>Revoking takes effect on the next report.</li>
          <li>Wrong guesses at the admin secret are limited and logged in the Admin log.</li>
          <li>Tokens travel as they do today. On a network, use a trusted network or a TLS proxy.</li>
        </ul>
      </Panel>
    </Section>
  );
}

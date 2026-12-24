// A group channel an Admin is not a member of (#1490, mockup/podium-group-channels.html): the page that says so and offers the read, the warning with a way to cancel, and then the read itself, which is the
// channel's own thread with nothing to send. Nothing is read until the Admin confirms the warning; cancelling reads nothing. The admin secret is offered no read at all.
import { useEffect, useMemo, useState } from "react";
import { liveReaders, type AdminRead, type GroupChannelInfo, type GroupChannelOther } from "../chatData";
import { ChatGroupChannel, type GroupChannelProps } from "./ChatGroupChannel";
import { BeforeRead, ReadWarning } from "./GroupChannelReads";

/** The channel as the thread draws it when the Admin is not in it: no people or agents of its own, and nothing the Admin may change. */
const standIn = (o: GroupChannelOther): GroupChannelInfo => ({
  id: o.id,
  groupId: o.groupId,
  name: o.name,
  thread: o.id,
  unread: 0,
  mentions: 0,
  paused: false,
  pausedByAdmin: null,
  pausedForEveryone: false,
  disconnected: false,
  disconnectedForEveryone: false,
  agents: [],
  people: [],
  adminReading: [],
  can: { pause: false, disconnect: false, stopEveryone: false },
});

type Props = Omit<GroupChannelProps, "channel" | "asAdmin"> & {
  other: GroupChannelOther;
  /** Signed in with the admin secret, which names no one and so cannot read. */
  secret: boolean;
  /** The Admin's own name, as the members are told it. */
  as: string;
};

export function ChatGroupChannelOther({ other, secret, as, ...p }: Props) {
  const [step, setStep] = useState<"before" | "warning" | "reading">("before");
  const [records, setRecords] = useState<AdminRead[]>([]);
  const stand = useMemo(() => standIn(other), [other]);
  // Who read it and when, which an Admin told of an empty channel finds here (never any text). It reads again on the console's signal, and is not read while the Admin reads.
  const { api, rev } = p;
  const id = other.groupId;
  useEffect(() => {
    if (secret || step === "reading") return;
    let live = true;
    api.groupChannelReads(id).then((r) => live && setRecords(r.adminReads), () => {});
    return () => {
      live = false;
    };
  }, [api, id, rev, secret, step]);
  if (step === "reading") return <ChatGroupChannel {...p} channel={stand} asAdmin={{ members: other.members, onStop: () => setStep("before") }} />;
  return (
    <>
      <BeforeRead other={other} secret={secret} readers={liveReaders(other.adminReading, p.serverNow)} records={records} onOpen={() => setStep("warning")} onBack={p.onBack} />
      {step === "warning" && <ReadWarning name={other.name} members={other.members} as={as} onCancel={() => setStep("before")} onRead={() => setStep("reading")} />}
    </>
  );
}

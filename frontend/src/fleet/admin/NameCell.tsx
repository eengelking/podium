// A person's name in an Admin table (#182, #1390): an Administrator is marked by the name's color, tooltip and screen-reader words.
// The name may take two lines, and is cut with its title only when two cannot hold it.
export function NameCell({ name, admin }: { name: string; admin: boolean }) {
  return (
    <>
      <span className={admin ? "who sg-name isadmin" : "who sg-name"} title={admin ? `${name}. Administrator: can open Admin with their own token` : name}>
        <bdi>{name}</bdi>
      </span>
      {admin && <span className="vh"> (administrator)</span>}
    </>
  );
}

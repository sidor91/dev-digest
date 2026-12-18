/* A dashed empty state with a link to where the missing thing is created (AC-37, AC-41). */
import Link from "next/link";
import { Icon, type IconName } from "@devdigest/ui";
import { s } from "./styles";

export function EmptyBlock({
  icon,
  title,
  body,
  cta,
  href,
}: {
  icon: IconName;
  title: string;
  body: string;
  /** Link text; omit with `href` for a state with no link. */
  cta?: string;
  href?: string;
}) {
  const I = Icon[icon];
  return (
    <div style={s.empty}>
      <div style={s.emptyIcon}>
        <I size={20} />
      </div>
      <div style={s.emptyTitle}>{title}</div>
      <div style={s.emptyBody}>{body}</div>
      {cta && href && (
        <Link href={href} style={s.emptyLink}>
          {cta}
        </Link>
      )}
    </div>
  );
}

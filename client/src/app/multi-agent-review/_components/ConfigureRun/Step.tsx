/* One numbered step of the Configure run page: a number, a title, an optional action, a body. */
import React from "react";
import { s } from "./styles";

export function Step({
  number,
  title,
  action,
  children,
}: {
  number: number;
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section style={s.step}>
      <div style={s.stepHeader}>
        <div style={s.stepTitle}>
          <span aria-hidden="true" style={s.stepNumber}>
            {number}
          </span>
          <h2 style={s.stepLabel}>{title}</h2>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

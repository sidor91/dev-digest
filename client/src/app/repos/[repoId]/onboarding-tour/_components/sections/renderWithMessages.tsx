import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import messages from "../../../../../../../messages/en/onboarding.json";

export { messages };

/** Renders a section component with the onboarding messages, as the page provides them. */
export function renderWithMessages(ui: ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ onboarding: messages }}>
      {ui}
    </NextIntlClientProvider>,
  );
}

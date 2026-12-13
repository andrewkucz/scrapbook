import { Input } from "@scrapbook/ui/components/input";
import { ExternalLink } from "lucide-react";

import { asString, RawValue } from "../shared";
import type { FieldKindUi } from "../types";

export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function OutLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 underline-offset-2 hover:underline"
      onClick={(e) => e.stopPropagation()}
    >
      {children}
      <ExternalLink className="size-3" />
    </a>
  );
}

export const url: FieldKindUi<"url"> = {
  defaultOptions: () => ({}),
  sortable: true,
  Widget: ({ id, value, onChange, invalid }) => {
    const v = asString(value);
    return (
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="url"
          placeholder="https://"
          value={v}
          aria-invalid={invalid || undefined}
          onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
        />
        {/^https?:\/\//.test(v) && <OutLink href={v}>Open</OutLink>}
      </div>
    );
  },
  Cell: ({ value }) =>
    value == null ? null : typeof value === "string" ? (
      <OutLink href={value}>{hostOf(value)}</OutLink>
    ) : (
      <RawValue value={value} />
    ),
};

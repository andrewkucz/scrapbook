import { Button } from "@scrapbook/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@scrapbook/ui/components/dialog";
import { Terminal } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { type CurlResult, curlProblem, curlVariables } from "@/lib/automation";
import { errorMessage } from "@/lib/errors";
import { client } from "@/utils/orpc";

import { JsonBlock } from "./json-block";

type CurlInput = { id: string; recordId?: string; url?: string };

/** Thrown inside the clipboard promise when the API can't render a request. */
class NoCurl extends Error {
  constructor(readonly result: CurlResult) {
    super(curlProblem(result) ?? "No request");
  }
}

/**
 * Copies text that is still being fetched. A `ClipboardItem` with a promise keeps the click's
 * user activation (Safari needs it); elsewhere, write once the text is there.
 */
async function copyPending(text: Promise<string>): Promise<void> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    return;
  }
  await navigator.clipboard.writeText(await text);
}

function variablesHint(curl: string): string {
  const vars = curlVariables(curl);
  if (vars.length === 0) return "It makes the same request a send would.";
  const sig = vars.includes("$SIGNATURE")
    ? " $SIGNATURE is the HMAC of the timestamp and body; compute it with your secret."
    : "";
  return `Secrets are shell variables: set ${vars.join(", ")} before running it.${sig}`;
}

/**
 * "Copy as curl": renders the request a send would make (`destinations.curl`) and copies it.
 * When the request can't be built, a toast says why; when the clipboard refuses, the command
 * shows in a dialog instead. Render `dialog` once next to the button(s).
 */
export function useCopyCurl() {
  const [shown, setShown] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const copy = async (input: CurlInput) => {
    setPending(true);
    const result = client.destinations.curl(input);
    const text = result.then((r) => {
      if (r.curl === null) throw new NoCurl(r);
      return r.curl;
    });
    try {
      await copyPending(text);
      toast.success("Copied as curl", { description: variablesHint(await text) });
    } catch {
      const outcome = await text.then(
        (curl) => ({ curl }),
        (error: unknown) => ({ error }),
      );
      if ("curl" in outcome) {
        // The API answered but the clipboard refused (permissions, no focus): show it.
        setShown(outcome.curl);
      } else {
        toast.error("Couldn't render the request", {
          description:
            outcome.error instanceof NoCurl ? outcome.error.message : errorMessage(outcome.error),
        });
      }
    } finally {
      setPending(false);
    }
  };

  const dialog = (
    <Dialog open={shown !== null} onOpenChange={(o) => !o && setShown(null)}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Copy as curl</DialogTitle>
          <DialogDescription>
            The clipboard wasn't available; select the command and copy it.{" "}
            {shown && variablesHint(shown)}
          </DialogDescription>
        </DialogHeader>
        <JsonBlock value={shown} className="select-all" />
      </DialogContent>
    </Dialog>
  );

  return { copy, pending, dialog };
}

/** A "Copy as curl" button for one destination and target. */
export function CopyCurlButton({
  input,
  disabled,
  size = "default",
  variant = "outline",
}: {
  input: CurlInput;
  disabled?: boolean;
  size?: "default" | "sm" | "xs";
  variant?: "outline" | "ghost";
}) {
  const { copy, pending, dialog } = useCopyCurl();
  return (
    <>
      <Button
        type="button"
        size={size}
        variant={variant}
        disabled={disabled || pending}
        onClick={() => void copy(input)}
        title="The request a send would make, with secrets as shell variables ($API_KEY, $TOKEN, $SIGNATURE…)"
      >
        <Terminal /> Copy as curl
      </Button>
      {dialog}
    </>
  );
}

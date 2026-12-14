/**
 * Agent proposals in triage (ADR 0022): what an agent proposed, and the person's choices —
 * accept as proposed, edit and accept (records), or dismiss. No routes, rules or reprocessing.
 */
import type { InboxItem, Proposal, RecordItem, TypeDef } from "@scrapbook/contract";
import { Alert, AlertDescription, AlertTitle } from "@scrapbook/ui/components/alert";
import { Button } from "@scrapbook/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@scrapbook/ui/components/dialog";
import { Label } from "@scrapbook/ui/components/label";
import { Table, TableBody, TableCell, TableHead, TableRow } from "@scrapbook/ui/components/table";
import { cn } from "@scrapbook/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, ExternalLink, Pencil, Send, TriangleAlert, X } from "lucide-react";
import { useEffect, useState } from "react";

import { FieldCell, FieldWidget } from "@/fields/registry";
import { proposalFormValues, proposalPayload, proposalRows } from "@/lib/agents";
import { errorMessage } from "@/lib/errors";
import { canDecide, isKeyboardShortcut } from "@/lib/inbox";
import { orpc } from "@/utils/orpc";

import type { useInboxActions } from "./inbox-item-card";

type Actions = ReturnType<typeof useInboxActions>;
type RecordProposal = Extract<Proposal, { kind: "record" }>;
type SendProposal = Extract<Proposal, { kind: "send" }>;

/** What the agent proposed: a record's values, or a send. */
export function ProposalDetails({ item, proposal }: { item: InboxItem; proposal: Proposal }) {
  return proposal.kind === "record" ? (
    <RecordProposalDetails item={item} proposal={proposal} />
  ) : (
    <SendProposalDetails proposal={proposal} />
  );
}

function RecordProposalDetails({ item, proposal }: { item: InboxItem; proposal: RecordProposal }) {
  const type = useQuery(orpc.types.get.queryOptions({ input: { id: proposal.typeId } }));
  const typeName = type.data?.name ?? proposal.typeName ?? "(deleted type)";

  return (
    <div className="grid gap-2">
      <p className="text-xs">
        <span className="text-muted-foreground">New record of type </span>
        {type.data ? (
          <Link
            to="/types/$typeId"
            params={{ typeId: proposal.typeId }}
            className="font-medium underline underline-offset-2"
          >
            {typeName}
          </Link>
        ) : (
          <strong>{typeName}</strong>
        )}
      </p>
      {type.data ? (
        <ProposalValues item={item} type={type.data} proposal={proposal} />
      ) : type.isError ? (
        <>
          <p className="text-muted-foreground text-xs">
            The type couldn't be loaded ({errorMessage(type.error)}). Proposed data:
          </p>
          <pre className="bg-muted overflow-auto p-2 text-xs">
            {JSON.stringify(proposal.data, null, 2)}
          </pre>
        </>
      ) : (
        <p className="text-muted-foreground text-xs">Loading the type…</p>
      )}
    </div>
  );
}

/** Read-only table of the proposed values, rendered like record cells; issues highlighted. */
function ProposalValues({
  item,
  type,
  proposal,
}: {
  item: InboxItem;
  type: TypeDef;
  proposal: RecordProposal;
}) {
  const { rows, otherIssues } = proposalRows(type.fields, proposal.data, proposal.issues);
  // Cells render from a record; this one only exists as a proposal.
  const record: RecordItem = {
    id: item.id,
    typeId: proposal.typeId,
    title: null,
    data: proposal.data,
    valid: proposal.issues.length === 0,
    issues: proposal.issues,
    relations: {},
    externalRefs: [],
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };

  return (
    <div className="grid gap-2">
      {rows.length === 0 ? (
        <p className="text-muted-foreground text-xs">No values proposed.</p>
      ) : (
        <div className="border">
          <Table>
            <TableBody>
              {rows.map((r) => (
                <TableRow
                  key={r.field.id}
                  className={cn(r.issues.length > 0 && "bg-destructive/5")}
                >
                  <TableHead className="text-muted-foreground w-1/3 align-top font-normal whitespace-normal">
                    {r.field.name}
                    {r.field.hidden && <span className="ml-1 text-[10px]">(hidden)</span>}
                  </TableHead>
                  <TableCell className="align-top whitespace-normal">
                    <FieldCell field={r.field} value={r.value} record={record} />
                    {r.issues.map((m, i) => (
                      <p key={i} className="text-destructive mt-1 flex items-center gap-1 text-xs">
                        <TriangleAlert className="size-3 shrink-0" /> {m}
                      </p>
                    ))}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {otherIssues.length > 0 && (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>Issues</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {otherIssues.map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {canDecide(item.status)
        ? proposal.issues.length > 0 && (
            <p className="text-muted-foreground text-xs">
              {type.settings.strict
                ? "This type is strict, so accepting as is fails. Edit the values first."
                : 'Accepting as is saves the record as "needs fixing". Edit it first to fix the values.'}
            </p>
          )
        : item.recordId && (
            <p className="text-muted-foreground text-xs">
              As the agent proposed them; the saved record has any edits made on accepting.
            </p>
          )}
    </div>
  );
}

function SendProposalDetails({ proposal }: { proposal: SendProposal }) {
  const record = useQuery({
    ...orpc.records.get.queryOptions({ input: { id: proposal.recordId ?? "" } }),
    enabled: !!proposal.recordId,
  });
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
      <Send className="text-muted-foreground size-3.5" />
      <span className="text-muted-foreground">Send</span>
      {proposal.recordId ? (
        <Link
          to="/records/$recordId"
          params={{ recordId: proposal.recordId }}
          className="font-medium underline underline-offset-2"
        >
          {record.data?.title ?? (record.isError ? "(deleted record)" : "the record")}
        </Link>
      ) : proposal.url ? (
        <a
          href={proposal.url}
          target="_blank"
          rel="noreferrer"
          className="flex min-w-0 items-center gap-1 font-medium underline underline-offset-2"
        >
          <span className="truncate">{proposal.url}</span>
          <ExternalLink className="size-3 shrink-0" />
        </a>
      ) : null}
      <span className="text-muted-foreground">to</span>
      <Link
        to="/destinations/$destinationId"
        params={{ destinationId: proposal.destinationId }}
        className="font-medium underline underline-offset-2"
      >
        {proposal.destinationName ?? "(deleted destination)"}
      </Link>
    </div>
  );
}

/** Accept, edit and accept (records), or dismiss. `x` dismisses the selected item. */
export function ProposalTriage({
  item,
  proposal,
  selected,
  actions,
}: {
  item: InboxItem;
  proposal: Proposal;
  selected?: boolean;
  actions: Actions;
}) {
  const [editing, setEditing] = useState(false);
  const pending = actions.decide.isPending;
  const dismiss = () => actions.decide.mutate({ id: item.id, decision: { kind: "dismiss" } });

  // Only `x` for proposals: number keys pick routes, and proposals have none.
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isKeyboardShortcut(e) || actions.decide.isPending || e.key !== "x") return;
      e.preventDefault();
      dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div
      className="flex flex-wrap items-center gap-1.5 border-t pt-3"
      onClick={(e) => e.stopPropagation()}
    >
      <Button
        size="sm"
        disabled={pending}
        onClick={() => actions.decide.mutate({ id: item.id, decision: { kind: "accept" } })}
      >
        <Check /> {item.status === "failed" ? "Accept again" : "Accept"}
      </Button>
      {proposal.kind === "record" && (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => setEditing(true)}>
          <Pencil /> Edit & accept
        </Button>
      )}
      <Button size="sm" variant="ghost" disabled={pending} onClick={dismiss}>
        <X /> Dismiss
        {selected && <kbd className="text-[10px] opacity-60">x</kbd>}
      </Button>
      <span className="text-muted-foreground ml-auto text-xs">
        {proposal.kind === "record" ? "Accepting creates the record." : "Accepting sends it now."}
      </span>
      {proposal.kind === "record" && editing && (
        <EditProposalDialog
          item={item}
          proposal={proposal}
          actions={actions}
          onOpenChange={setEditing}
        />
      )}
    </div>
  );
}

/** The type's generated form, prefilled with the proposal; submitting accepts the edited data. */
function EditProposalDialog({
  item,
  proposal,
  actions,
  onOpenChange,
}: {
  item: InboxItem;
  proposal: RecordProposal;
  actions: Actions;
  onOpenChange: (open: boolean) => void;
}) {
  const type = useQuery(orpc.types.get.queryOptions({ input: { id: proposal.typeId } }));
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit & accept</DialogTitle>
          <DialogDescription>
            Change the proposed values, then create the record. The proposal itself stays as the
            agent sent it.
          </DialogDescription>
        </DialogHeader>
        {type.data ? (
          <ProposalForm
            type={type.data}
            proposal={proposal}
            pending={actions.decide.isPending}
            onSubmit={(data) =>
              actions.decide.mutate(
                { id: item.id, decision: { kind: "accept", data } },
                { onSuccess: () => onOpenChange(false) },
              )
            }
          />
        ) : (
          <p className="text-muted-foreground text-xs">
            {type.isError ? errorMessage(type.error) : "Loading the type…"}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ProposalForm({
  type,
  proposal,
  pending,
  onSubmit,
}: {
  type: TypeDef;
  proposal: RecordProposal;
  pending: boolean;
  onSubmit: (data: Record<string, unknown>) => void;
}) {
  const [values, setValues] = useState(() => proposalFormValues(type.fields, proposal.data));
  const issuesFor = (key: string) => proposal.issues.filter((i) => i.field === key);

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(proposalPayload(type.fields, values));
      }}
    >
      {type.fields.map((field) => {
        const id = `proposal-${field.id}`;
        const issues = issuesFor(field.key);
        return (
          <div key={field.id} className="grid gap-1.5">
            <Label htmlFor={id}>
              {field.name}
              {field.required && <span className="text-destructive">*</span>}
              {field.hidden && <span className="text-muted-foreground text-[10px]">(hidden)</span>}
            </Label>
            {field.description && (
              <p className="text-muted-foreground text-xs">{field.description}</p>
            )}
            <FieldWidget
              id={id}
              field={field}
              value={values[field.key]}
              invalid={issues.length > 0}
              onChange={(v) => setValues((prev) => ({ ...prev, [field.key]: v }))}
            />
            {issues.map((issue, i) => (
              <p key={i} className="text-destructive text-xs">
                Proposed value: {issue.message}
              </p>
            ))}
          </div>
        );
      })}
      <DialogFooter>
        <Button type="submit" disabled={pending}>
          <Check /> {pending ? "Accepting…" : "Accept with these values"}
        </Button>
      </DialogFooter>
    </form>
  );
}

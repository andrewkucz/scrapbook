/**
 * Agent proposals in triage (ADR 0022): what an agent proposed, and the person's choices —
 * accept as proposed, edit and accept (records), or dismiss. No routes, rules, moving or
 * reprocessing: the server refuses those for proposals.
 */
import {
  Button,
  HStack,
  Image,
  Label,
  LabeledContent,
  ProgressView,
  Section,
  Spacer,
  Text,
  VStack,
} from "@expo/ui/swift-ui";
import {
  bold,
  disabled,
  font,
  foregroundStyle,
  lineLimit,
  textSelection,
} from "@expo/ui/swift-ui/modifiers";
import type { InboxItem, Proposal, TriageDecision, TypeDef } from "@scrapbook/contract";
import { isEmptyValue } from "@scrapbook/fields/defs";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Alert } from "react-native";

import { formatValue } from "@/fields/format";
import { asText } from "@/fields/label";
import { errorMessage } from "@/lib/errors";
import { agentName } from "@/lib/inbox";
import { orpc } from "@/lib/orpc";
import { relativeTime } from "@/lib/relative-time";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const primary = foregroundStyle({ type: "hierarchical", style: "primary" });
const red = foregroundStyle("red");
const subheadline = font({ textStyle: "subheadline" });
const footnote = font({ textStyle: "footnote" });

type RecordProposal = Extract<Proposal, { kind: "record" }>;
type SendProposal = Extract<Proposal, { kind: "send" }>;

function openUrl(url: string) {
  void WebBrowser.openBrowserAsync(url).catch((e: unknown) =>
    Alert.alert("Couldn't open link", errorMessage(e)),
  );
}

/** Who proposed it, their note, and what they proposed. */
export function ProposalSections({ item, proposal }: { item: InboxItem; proposal: Proposal }) {
  return (
    <>
      <Section>
        <HStack spacing={10}>
          <Image systemName="sparkles" color="purple" size={17} />
          <Text modifiers={[bold()]}>{`Agent: ${agentName(item) ?? "agent"}`}</Text>
          <Spacer />
          <Text modifiers={[secondary, subheadline]}>{relativeTime(item.createdAt)}</Text>
        </HStack>
        {item.text ? (
          <Text modifiers={[subheadline, textSelection(true)]}>{item.text}</Text>
        ) : (
          <Text modifiers={[secondary, subheadline]}>No note.</Text>
        )}
      </Section>
      {proposal.kind === "record" ? (
        <RecordProposalSection item={item} proposal={proposal} />
      ) : (
        <SendProposalSection proposal={proposal} />
      )}
    </>
  );
}

function RecordProposalSection({ item, proposal }: { item: InboxItem; proposal: RecordProposal }) {
  const type = useQuery(orpc.types.get.queryOptions({ input: { id: proposal.typeId } }));
  const typeName = type.data?.name ?? proposal.typeName ?? "(deleted type)";
  const decided = item.status === "done";
  return (
    <Section
      title={`New ${typeName}`}
      footer={
        decided && item.recordId ? (
          <Text>As the agent proposed it; the saved record has any edits made on accepting.</Text>
        ) : type.data && proposal.issues.length > 0 ? (
          <Text>
            {type.data.settings.strict
              ? "This type is strict, so accepting as is fails. Edit the values first."
              : "Accepting as is saves the record as “needs fixing”. Edit it first to fix the values."}
          </Text>
        ) : undefined
      }
    >
      {type.data ? (
        <ProposalValues type={type.data} proposal={proposal} />
      ) : type.error ? (
        <>
          <Text modifiers={[secondary, footnote]}>
            {`The type couldn't be loaded (${errorMessage(type.error)}). Proposed data:`}
          </Text>
          <Text modifiers={[footnote, textSelection(true)]}>
            {JSON.stringify(proposal.data, null, 2)}
          </Text>
        </>
      ) : (
        <ProgressView />
      )}
    </Section>
  );
}

/** The proposed values in the type's field order, labelled and formatted; issues in red. */
function ProposalValues({ type, proposal }: { type: TypeDef; proposal: RecordProposal }) {
  const keys = new Set(type.fields.map((f) => f.key));
  const rows = type.fields
    .map((field) => ({
      field,
      value: proposal.data[field.key],
      issues: proposal.issues.filter((i) => i.field === field.key).map((i) => i.message),
    }))
    .filter((r) => !isEmptyValue(r.value) || r.issues.length > 0);
  const otherIssues = proposal.issues
    .filter((i) => !i.field || !keys.has(i.field))
    .map((i) => (i.field ? `${i.field}: ${i.message}` : i.message));

  return (
    <>
      {rows.length === 0 ? <Text modifiers={[secondary]}>No values proposed.</Text> : null}
      {rows.map(({ field, value, issues }) => {
        // A value with an issue shows as sent: formatting could hide the problem (a 9 of 5).
        const text = (issues.length ? "" : formatValue(field, value)) || asText(value);
        const long = field.kind === "longText" || text.length > 40;
        return (
          <VStack key={field.id} alignment="leading" spacing={4}>
            {long ? (
              <>
                <Text modifiers={[secondary, footnote]}>{field.name}</Text>
                <Text modifiers={[textSelection(true), lineLimit(12)]}>{text || "—"}</Text>
              </>
            ) : (
              <LabeledContent label={field.name}>
                <Text modifiers={[textSelection(true)]}>{text || "—"}</Text>
              </LabeledContent>
            )}
            {issues.map((m, n) => (
              <Label
                key={n}
                title={m}
                systemImage="exclamationmark.triangle"
                modifiers={[red, footnote]}
              />
            ))}
          </VStack>
        );
      })}
      {otherIssues.map((m, n) => (
        <Label
          key={`other-${n}`}
          title={m}
          systemImage="exclamationmark.triangle"
          modifiers={[red, footnote]}
        />
      ))}
    </>
  );
}

function SendProposalSection({ proposal }: { proposal: SendProposal }) {
  const recordId = proposal.recordId;
  const record = useQuery({
    ...orpc.records.get.queryOptions({ input: { id: recordId ?? "" } }),
    enabled: Boolean(recordId),
  });
  const url = proposal.url;
  return (
    <Section title="Send">
      <LabeledContent label="To">
        <Text>{proposal.destinationName ?? "(deleted destination)"}</Text>
      </LabeledContent>
      {recordId ? (
        <Button
          onPress={() => router.push({ pathname: "/record/[id]", params: { id: recordId } })}
          modifiers={[primary]}
        >
          <HStack spacing={10}>
            <Image systemName="doc.text" color="blue" size={17} />
            <Text modifiers={[lineLimit(1)]}>
              {record.data?.title ?? (record.error ? "(deleted record)" : "The record")}
            </Text>
            <Spacer />
            <Image systemName="chevron.right" color="gray" size={13} />
          </HStack>
        </Button>
      ) : url ? (
        <Button onPress={() => openUrl(url)} modifiers={[primary]}>
          <HStack spacing={10}>
            <Text modifiers={[foregroundStyle("blue"), lineLimit(2), subheadline]}>{url}</Text>
            <Spacer />
            <Image systemName="safari" color="blue" size={15} />
          </HStack>
        </Button>
      ) : null}
    </Section>
  );
}

/** Accept (again, when it failed), edit and accept (records), or dismiss. */
export function ProposalDecideSection({
  item,
  proposal,
  deciding,
  onDecide,
}: {
  item: InboxItem;
  proposal: Proposal;
  deciding: string | null;
  onDecide: (decision: TriageDecision, label: string) => void;
}) {
  const busy = deciding !== null;
  return (
    <Section
      footer={
        <Text>
          {proposal.kind === "record" ? "Accepting creates the record." : "Accepting sends it now."}
        </Text>
      }
    >
      <Button
        onPress={() => onDecide({ kind: "accept" }, "accept")}
        modifiers={[primary, disabled(busy)]}
      >
        <HStack spacing={10}>
          <Image systemName="checkmark.circle.fill" color="blue" size={20} />
          <Text modifiers={[bold()]}>{item.status === "failed" ? "Accept again" : "Accept"}</Text>
          <Spacer />
          {deciding === "accept" ? <ProgressView /> : null}
        </HStack>
      </Button>
      {proposal.kind === "record" ? (
        <Button
          onPress={() => router.push({ pathname: "/inbox/accept/[id]", params: { id: item.id } })}
          modifiers={[primary, disabled(busy)]}
        >
          <HStack spacing={10}>
            <Image systemName="pencil.circle" color="blue" size={20} />
            <Text>Edit & accept</Text>
            <Spacer />
            <Image systemName="chevron.right" color="gray" size={13} />
          </HStack>
        </Button>
      ) : null}
      <Button
        role="destructive"
        onPress={() => onDecide({ kind: "dismiss" }, "dismiss")}
        modifiers={[disabled(busy)]}
      >
        <HStack spacing={10}>
          <Image systemName="xmark.bin" color="red" size={17} />
          <Text modifiers={[red]}>Dismiss</Text>
          <Spacer />
          {deciding === "dismiss" ? <ProgressView /> : null}
        </HStack>
      </Button>
    </Section>
  );
}

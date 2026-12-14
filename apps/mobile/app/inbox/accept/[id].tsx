import { ContentUnavailableView, Host, ProgressView } from "@expo/ui/swift-ui";
import { useQuery } from "@tanstack/react-query";
import { Stack, useLocalSearchParams } from "expo-router";

import { RecordForm } from "@/components/record-form";
import { errorMessage } from "@/lib/errors";
import { client, orpc, queryClient } from "@/lib/orpc";

/**
 * "Edit & accept" an agent's record proposal (ADR 0022): the type's form, prefilled with the
 * proposed data. Accepting creates the record with the edited data; the proposal itself stays
 * as the agent sent it.
 */
export default function AcceptProposalScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const item = useQuery(orpc.inbox.get.queryOptions({ input: { id } }));
  const proposal = item.data?.proposal?.kind === "record" ? item.data.proposal : null;
  const type = useQuery({
    ...orpc.types.get.queryOptions({ input: { id: proposal?.typeId ?? "" } }),
    enabled: Boolean(proposal),
  });

  async function accept(data: Record<string, unknown>) {
    const next = await client.inbox.decide({ id, decision: { kind: "accept", data } });
    queryClient.setQueryData(orpc.inbox.get.queryKey({ input: { id } }), next);
    void queryClient.invalidateQueries({ queryKey: orpc.inbox.list.key() });
    void queryClient.invalidateQueries({ queryKey: orpc.inbox.stats.key() });
    void queryClient.invalidateQueries({ queryKey: orpc.records.key() });
    void queryClient.invalidateQueries({ queryKey: orpc.types.key() });
    // A failed accept (e.g. a strict type rejected the data) can be fixed and accepted again.
    if (next.status === "failed") throw new Error(next.error ?? "Couldn't create the record");
  }

  if (proposal && type.data) {
    return (
      <RecordForm
        type={type.data}
        record={null}
        proposal={{ data: proposal.data, issues: proposal.issues, accept }}
      />
    );
  }

  const error = item.error ?? type.error;
  const notAProposal = item.data && !proposal;
  return (
    <>
      <Stack.Screen options={{ title: "Edit & accept", headerLargeTitle: false }} />
      <Host style={{ flex: 1 }}>
        {error || notAProposal ? (
          <ContentUnavailableView
            title={notAProposal ? "Nothing to accept" : "Couldn't load"}
            systemImage="exclamationmark.triangle"
            description={
              notAProposal ? "This item isn't a record proposal." : errorMessage(error ?? null)
            }
          />
        ) : (
          <ProgressView />
        )}
      </Host>
    </>
  );
}

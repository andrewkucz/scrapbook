import type { TypeDef, TypeTemplate } from "@scrapbook/contract";
import { Badge } from "@scrapbook/ui/components/badge";
import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@scrapbook/ui/components/card";
import { VIEW_KIND_INFO } from "@scrapbook/fields/views";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Check, Plus } from "lucide-react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { client, orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/types/library")({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(orpc.types.templates.queryOptions()),
      context.queryClient.ensureQueryData(orpc.types.list.queryOptions()),
    ]),
  component: TypeLibrary,
});

function TypeLibrary() {
  const { data: templates } = useSuspenseQuery(orpc.types.templates.queryOptions());
  const { data: types } = useSuspenseQuery(orpc.types.list.queryOptions());
  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Type library</h1>
        <Link to="/types/new" className={buttonVariants({ variant: "outline" })}>
          <Plus /> Start from scratch
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        Ready-made types to copy into this workspace. The copy is yours: rename it, change its
        fields or delete it.
      </p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {templates.map((t) => (
          <TemplateCard key={t.key} template={t} existing={types.find((x) => x.key === t.key)} />
        ))}
      </div>
    </div>
  );
}

/** `existing` is the workspace's type with the template's key, usually an earlier copy. */
function TemplateCard({ template, existing }: { template: TypeTemplate; existing?: TypeDef }) {
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const add = useMutation({
    mutationFn: () => client.types.addTemplate({ key: template.key }),
    onSuccess: async (type) => {
      toast.success(`Added ${type.name}`, {
        action: {
          label: "Open",
          onClick: () => void navigate({ to: "/types/$typeId", params: { typeId: type.id } }),
        },
      });
      await queryClient.invalidateQueries({ queryKey: orpc.types.list.key() });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Card size="sm" className="h-full">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <span className="text-lg">{template.icon}</span>
          {template.name}
          {existing && (
            <Badge variant="secondary">
              <Check /> Added
            </Badge>
          )}
        </CardTitle>
        <CardDescription>{template.description}</CardDescription>
      </CardHeader>
      <CardContent className="grid flex-1 content-start gap-3">
        <p className="text-muted-foreground text-xs">
          <span className="text-foreground">{template.fields.length} fields:</span>{" "}
          {template.fields.map((f) => f.name).join(", ")}
        </p>
        <div className="flex flex-wrap gap-1">
          {template.views.map((v) => (
            <Badge key={v.name} variant="secondary">
              {VIEW_KIND_INFO[v.kind].label}
            </Badge>
          ))}
        </div>
      </CardContent>
      <CardFooter className="gap-2">
        {existing ? (
          <>
            <Link
              to="/types/$typeId"
              params={{ typeId: existing.id }}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Open
            </Link>
            <Button variant="ghost" size="sm" disabled={add.isPending} onClick={() => add.mutate()}>
              Add another copy
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            disabled={add.isPending}
            onClick={() => add.mutate()}
            aria-label={`Add ${template.name}`}
          >
            <Plus /> Add
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}

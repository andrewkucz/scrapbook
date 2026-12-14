import { createFileRoute } from "@tanstack/react-router";

import SignInForm from "@/components/sign-in-form";
import { redirectIfSignedIn } from "@/lib/auth-redirect";

export const Route = createFileRoute("/login")({
  beforeLoad: ({ context }) => redirectIfSignedIn(context.queryClient),
  component: SignInForm,
});

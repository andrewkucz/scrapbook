import { createFileRoute } from "@tanstack/react-router";

import SignUpForm from "@/components/sign-up-form";
import { redirectIfSignedIn } from "@/lib/auth-redirect";

export const Route = createFileRoute("/_public/signup")({
  beforeLoad: ({ context }) => redirectIfSignedIn(context.queryClient),
  component: SignUpForm,
});

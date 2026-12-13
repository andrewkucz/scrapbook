import { Button, Form, Host, SecureField, Section, Text, TextField } from "@expo/ui/swift-ui";
import {
  autocorrectionDisabled,
  buttonStyle,
  disabled,
  foregroundStyle,
  keyboardType,
  submitLabel,
  textContentType,
  textInputAutocapitalization,
} from "@expo/ui/swift-ui/modifiers";
import { useState } from "react";
import { View } from "react-native";

import { authClient } from "@/lib/auth-client";

type Mode = "sign-in" | "sign-up";

export default function SignInScreen() {
  const [mode, setMode] = useState<Mode>("sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const isSignUp = mode === "sign-up";
  const canSubmit =
    !pending && email.trim() !== "" && password !== "" && (!isSignUp || name.trim() !== "");

  async function submit() {
    if (!canSubmit) return;
    setPending(true);
    setError(null);
    const result = isSignUp
      ? await authClient.signUp.email({ name: name.trim(), email: email.trim(), password })
      : await authClient.signIn.email({ email: email.trim(), password });
    // On success the session store updates and the root layout swaps to the home screen.
    if (result.error) {
      setError(result.error.message ?? result.error.statusText ?? "Something went wrong");
      setPending(false);
    }
  }

  return (
    <View className="flex-1">
      <Host style={{ flex: 1 }}>
        <Form>
          <Section
            title={isSignUp ? "Create account" : "Sign in"}
            footer={error ? <Text modifiers={[foregroundStyle("red")]}>{error}</Text> : undefined}
          >
            {isSignUp ? (
              <TextField
                placeholder="Name"
                onTextChange={setName}
                modifiers={[textContentType("name"), submitLabel("next")]}
              />
            ) : null}
            <TextField
              placeholder="Email"
              onTextChange={setEmail}
              modifiers={[
                keyboardType("email-address"),
                textContentType("username"),
                textInputAutocapitalization("never"),
                autocorrectionDisabled(),
                submitLabel("next"),
              ]}
            />
            <SecureField
              placeholder="Password"
              onTextChange={setPassword}
              modifiers={[
                textContentType(isSignUp ? "newPassword" : "password"),
                submitLabel("go"),
              ]}
            />
          </Section>
          <Section>
            <Button
              label={pending ? "Please wait…" : isSignUp ? "Create account" : "Sign in"}
              onPress={() => void submit()}
              modifiers={[disabled(!canSubmit)]}
            />
            <Button
              label={isSignUp ? "Have an account? Sign in" : "New here? Create an account"}
              onPress={() => {
                setError(null);
                setMode(isSignUp ? "sign-in" : "sign-up");
              }}
              modifiers={[
                buttonStyle("borderless"),
                foregroundStyle({ type: "hierarchical", style: "secondary" }),
              ]}
            />
          </Section>
        </Form>
      </Host>
    </View>
  );
}

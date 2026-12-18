/**
 * In-app feedback (ADR 0031): a note about the app, filed as a GitHub issue with the page and
 * element it was written on, so an agent can find the code and act on it later.
 */
import { oc } from "@orpc/contract";
import { z } from "zod";

/** The GitHub label every feedback issue gets; agents filter on it. */
export const FEEDBACK_LABEL = "in-app-feedback";

const shortText = (max: number) => z.string().max(max);

/** The element picked on the page, described so it can be found in the code. */
export const feedbackElementSchema = z.object({
  /** CSS selector from the nearest id (or `body`). */
  selector: shortText(500),
  tag: shortText(40),
  /** Visible text, trimmed and shortened. */
  text: shortText(300).optional(),
  ariaLabel: shortText(200).optional(),
  /** shadcn `data-slot` names from the outside in, e.g. `card > card-footer > button`. */
  slots: z.array(shortText(60)).max(20),
  /** React components from the outside in, nearest last. */
  components: z.array(shortText(80)).max(20),
  /** The element's HTML, shortened. */
  html: shortText(1000).optional(),
});
export type FeedbackElement = z.infer<typeof feedbackElementSchema>;

export const feedbackContextSchema = z.object({
  /** Matched route ids from the root down, e.g. `/_auth/types/$typeKey`. */
  routeIds: z.array(shortText(200)).max(20),
  pathname: shortText(500),
  search: shortText(1000).optional(),
  params: z.record(z.string(), shortText(200)).optional(),
  viewport: z.object({ width: z.number().int(), height: z.number().int() }).optional(),
  userAgent: shortText(400).optional(),
  element: feedbackElementSchema.optional(),
});
export type FeedbackContext = z.infer<typeof feedbackContextSchema>;

export const feedbackContract = {
  feedback: {
    create: oc
      .route({
        method: "POST",
        path: "/feedback",
        tags: ["feedback"],
        summary: "File feedback about the app as a GitHub issue",
      })
      .input(
        z.object({
          message: z.string().trim().min(1).max(10_000),
          context: feedbackContextSchema,
        }),
      )
      .output(z.object({ number: z.number().int(), url: z.string() })),
  },
};

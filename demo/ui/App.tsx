import React, { useEffect, useMemo, useState } from "react";
import {
  Alert,
  AlertActionCloseButton,
  AlertActionLink,
  AlertGroup,
  Button,
  Content,
  ContentVariants,
  ExpandableSection,
  ExternalLinkAltIcon,
  Label,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
} from "./patternfly.js";
import "./demo.css";
import type { WorkerMessage } from "../shared/messages.js";
import { FLAGS, describeAgama, describeDataset, requestState } from "./logic.js";
import type { About, SessionFlags, ToastLimiter, WorkerLike } from "./logic.js";
import { selectMessages } from "./messages.js";
import type { Messages } from "./messages.js";

// The UI of the demo: the welcome dialog, the badge which opens it and the message about the ignored
// changes. It is a separate React application with its own root, it is independent of the Agama UI
// (see SPECIFICATION.md section 7.4). The look comes from PatternFly, the same version as Agama uses.

// how long the message about an ignored change is shown
const TOAST_MS = 5000;

// the web site of the Agama project, the same for all the languages of the texts
const AGAMA_URL = "https://agama-project.github.io";

export interface AppProps {
  // the preferred languages of the browser, used until the language of the Agama UI is known
  preferred: readonly string[];
  // the Service Worker, null if the page is not controlled
  worker: WorkerLike | null;
  flags: SessionFlags;
  limiter: ToastLimiter;
}

// the details of the build in an expandable section, nothing if they are not available
function Details({ messages, about }: { messages: Messages; about: About | undefined }) {
  const [expanded, setExpanded] = useState(false);
  if (!about) return null;

  const rows: [string, string][] = [
    [messages.buildDate, about.build.date],
    [messages.agamaVersion, describeAgama(about.agama)],
    [messages.demoVersion, describeDataset(about.demo, messages.modified)],
    ...about.datasets.map((dataset): [string, string] => [
      messages.dataVersion + (about.datasets.length > 1 ? ` (${dataset.title ?? dataset.id})` : ""),
      describeDataset(dataset, messages.modified),
    ]),
  ];

  return (
    <ExpandableSection
      toggleText={messages.detailsToggle}
      isExpanded={expanded}
      onToggle={(_event, isExpanded) => setExpanded(isExpanded)}
    >
      {/* a plain two column grid: the term and its value in one row, small and without margins */}
      <dl
        style={{
          display: "grid",
          gridTemplateColumns: "max-content 1fr",
          columnGap: "var(--pf-t--global--spacer--lg)",
          rowGap: "var(--pf-t--global--spacer--xs)",
          margin: 0,
          fontSize: "var(--pf-t--global--font--size--sm)",
        }}
      >
        {rows
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <React.Fragment key={label}>
              <dt style={{ fontWeight: "var(--pf-t--global--font--weight--body--bold)" }}>
                {label}
              </dt>
              <dd style={{ margin: 0 }}>{value}</dd>
            </React.Fragment>
          ))}
      </dl>
    </ExpandableSection>
  );
}

function WelcomeDialog({
  messages,
  about,
  onClose,
}: {
  messages: Messages;
  about: About | undefined;
  onClose: () => void;
}) {
  return (
    <Modal isOpen variant="small" onClose={onClose} aria-labelledby="agama-demo-title">
      <ModalHeader title={messages.welcomeTitle} labelId="agama-demo-title" />
      <ModalBody>
        <Content component={ContentVariants.p}>{messages.intro}</Content>
        <Content component={ContentVariants.h3}>{messages.limitationsTitle}</Content>
        <Content component={ContentVariants.ul}>
          {messages.limitations.map((text) => (
            <Content component={ContentVariants.li} key={text}>
              {text}
            </Content>
          ))}
        </Content>

        <Content
          component={ContentVariants.small}
          style={{ display: "block", marginBlockStart: "var(--pf-t--global--spacer--md)" }}
        >
          {messages.privacy}
        </Content>

        <Content component={ContentVariants.p}>
          <a href={AGAMA_URL} target="_blank" rel="noopener noreferrer">
            {messages.learnMore} <ExternalLinkAltIcon aria-hidden="true" />
          </a>
        </Content>

        <Content>
          <Details messages={messages} about={about} />
        </Content>
      </ModalBody>
      <ModalFooter>
        <Button variant="primary" onClick={onClose}>
          {messages.continue}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

export default function App({ preferred, worker, flags, limiter }: AppProps) {
  // the dialog is shown once in a browser session
  const [welcomeOpen, setWelcomeOpen] = useState(() => !flags.has(FLAGS.welcome));
  const [about, setAbout] = useState<About>();
  // the language of the Agama UI ("de-DE"), the texts of the demo follow it
  const [language, setLanguage] = useState<string>();
  const messages = useMemo(
    () => selectMessages(language ? [language] : preferred),
    [language, preferred]
  );
  const [toasts, setToasts] = useState<number[]>([]);

  useEffect(() => {
    if (welcomeOpen) flags.set(FLAGS.welcome);
  }, [welcomeOpen, flags]);

  // the language of the Agama UI: a language selected before (the worker keeps it), not only the
  // language of the browser
  useEffect(() => {
    if (worker) {
      requestState(worker).then(
        (state) => setLanguage(state.language),
        (error) => console.warn("[agama-demo]", error)
      );
    }
  }, [worker]);

  // the details of the build, they are optional (the file is not cached, it changes with every build)
  useEffect(() => {
    fetch(new URL("demo/about.json", document.baseURI), { cache: "no-cache" })
      .then((response) => (response.ok ? response.json() : undefined))
      .then(setAbout, () => undefined);
  }, []);

  // the messages of the Service Worker, passed on by boot.js
  useEffect(() => {
    const listener = (event: Event) => {
      const message = (event as CustomEvent<WorkerMessage>).detail;

      // the language was changed in the Agama UI
      if (message?.type === "language-changed") setLanguage(message.language);
      // a toast for every ignored change, but not too often
      if (message?.type === "ignored" && limiter.allow())
        setToasts((current) => [...current, Date.now()]);
    };

    window.addEventListener("agama-demo:message", listener);
    return () => window.removeEventListener("agama-demo:message", listener);
  }, [limiter]);

  const removeToast = (id: number) => setToasts((current) => current.filter((t) => t !== id));

  return (
    <>
      {/* a small label in the corner, it does not change the layout of the Agama UI */}
      <div style={{ position: "fixed", left: "1rem", bottom: "1rem", zIndex: 400 }}>
        <Label
          color="orange"
          isCompact
          onClick={() => setWelcomeOpen(true)}
          aria-label={messages.badgeLabel}
        >
          {messages.badge}
        </Label>
      </div>

      {welcomeOpen && (
        <WelcomeDialog messages={messages} about={about} onClose={() => setWelcomeOpen(false)} />
      )}

      <AlertGroup isToast isLiveRegion>
        {toasts.map((id) => (
          <Alert
            key={id}
            variant="info"
            title={messages.toastTitle}
            timeout={TOAST_MS}
            onTimeout={() => removeToast(id)}
            actionClose={
              <AlertActionCloseButton
                aria-label={messages.toastClose}
                onClose={() => removeToast(id)}
              />
            }
            actionLinks={
              <AlertActionLink
                onClick={() => {
                  limiter.disable();
                  setToasts([]);
                }}
              >
                {messages.toastDisable}
              </AlertActionLink>
            }
          />
        ))}
      </AlertGroup>
    </>
  );
}

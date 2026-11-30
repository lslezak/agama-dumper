import React, { useCallback, useEffect, useState } from "react";
import {
  Alert,
  AlertActionCloseButton,
  AlertActionLink,
  AlertGroup,
  Button,
  Content,
  ContentVariants,
  FormGroup,
  FormSelect,
  FormSelectOption,
  Label,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
} from "./patternfly.js";
import type { StateReply, WorkerMessage } from "../shared/messages.js";
import { FLAGS, languageOptions, requestState, selectLanguage } from "./logic.js";
import type { SessionFlags, ToastLimiter, WorkerLike } from "./logic.js";
import type { Messages } from "./messages.js";

// The UI of the demo: the welcome dialog, the badge which opens it and the message about the ignored
// changes. It is a separate React application with its own root, it is independent of the Agama UI
// (see SPECIFICATION.md section 7.4). The look comes from PatternFly, the same version as Agama uses.

// how long the message about an ignored change is shown
const TOAST_MS = 5000;

// the web site of the Agama project, the same for all the languages of the texts
const AGAMA_URL = "https://agama-project.github.io";

export interface AppProps {
  messages: Messages;
  // the Service Worker, null if the page is not controlled
  worker: WorkerLike | null;
  flags: SessionFlags;
  limiter: ToastLimiter;
  // the names of the languages (languages.json of Agama), loaded in advance
  languageNames: Promise<Record<string, string>>;
}

function WelcomeDialog({
  messages,
  state,
  names,
  onLanguage,
  onClose,
}: {
  messages: Messages;
  state: StateReply | undefined;
  names: Record<string, string>;
  onLanguage: (language: string) => void;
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

        {state && (
          <FormGroup label={messages.languageLabel} fieldId="agama-demo-language">
            <FormSelect
              id="agama-demo-language"
              value={state.language}
              onChange={(_event, value) => onLanguage(value)}
              aria-label={messages.languageLabel}
            >
              {languageOptions(state.languages, names).map(({ id, name }) => (
                <FormSelectOption key={id} value={id} label={name} />
              ))}
            </FormSelect>
          </FormGroup>
        )}

        <Content
          component={ContentVariants.small}
          style={{ display: "block", marginBlockStart: "var(--pf-t--global--spacer--md)" }}
        >
          {messages.privacy}
        </Content>
        <Content component={ContentVariants.p}>
          <a href={AGAMA_URL} target="_blank" rel="noopener noreferrer">
            {messages.learnMore}
          </a>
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

export default function App({ messages, worker, flags, limiter, languageNames }: AppProps) {
  // the dialog is shown once in a browser session
  const [welcomeOpen, setWelcomeOpen] = useState(() => !flags.has(FLAGS.welcome));
  const [state, setState] = useState<StateReply>();
  const [names, setNames] = useState<Record<string, string>>({});
  const [toasts, setToasts] = useState<number[]>([]);

  useEffect(() => {
    if (welcomeOpen) flags.set(FLAGS.welcome);
  }, [welcomeOpen, flags]);

  const refresh = useCallback(() => {
    if (worker) requestState(worker).then(setState, (error) => console.warn("[agama-demo]", error));
  }, [worker]);

  useEffect(() => {
    languageNames.then(setNames, () => undefined);
    refresh();
  }, [languageNames, refresh]);

  // the messages of the Service Worker, passed on by boot.js
  useEffect(() => {
    const listener = (event: Event) => {
      const message = (event as CustomEvent<WorkerMessage>).detail;

      if (message?.type === "language-changed") refresh();
      // a toast for every ignored change, but not too often
      if (message?.type === "ignored" && limiter.allow())
        setToasts((current) => [...current, Date.now()]);
    };

    window.addEventListener("agama-demo:message", listener);
    return () => window.removeEventListener("agama-demo:message", listener);
  }, [limiter, refresh]);

  const changeLanguage = (language: string) => {
    if (!worker) return;
    // the selector shows the new language at once, the worker confirms it
    setState((current) => current && { ...current, language });
    selectLanguage(worker, language);
  };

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
        <WelcomeDialog
          messages={messages}
          state={state}
          names={names}
          onLanguage={changeLanguage}
          onClose={() => setWelcomeOpen(false)}
        />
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

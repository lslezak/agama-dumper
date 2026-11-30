// The PatternFly components used by the demo UI. They are imported from the directories of the
// components, not from the "@patternfly/react-core" package which re-exports everything: the
// bundler could not leave the unused components out and the demo UI would bring the styles of all
// of them (1.3 MB instead of a few tens of kB).
//
// If a new PatternFly version moves the files, this is the only place to change. "agama-demo check"
// type checks the demo UI against the PatternFly of the Agama checkout and finds such a change.

export {
  Alert,
  AlertActionCloseButton,
  AlertActionLink,
  AlertGroup,
} from "@patternfly/react-core/dist/esm/components/Alert/index.js";
export { Button } from "@patternfly/react-core/dist/esm/components/Button/index.js";
export {
  Content,
  ContentVariants,
} from "@patternfly/react-core/dist/esm/components/Content/index.js";
export { FormGroup } from "@patternfly/react-core/dist/esm/components/Form/index.js";
export {
  FormSelect,
  FormSelectOption,
} from "@patternfly/react-core/dist/esm/components/FormSelect/index.js";
export { Label } from "@patternfly/react-core/dist/esm/components/Label/index.js";
export {
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
} from "@patternfly/react-core/dist/esm/components/Modal/index.js";

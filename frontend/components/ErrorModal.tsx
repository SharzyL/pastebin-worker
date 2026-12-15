import { Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from "./ui/index.js"
import type { ModalProps } from "./ui/index.js"
import { useState } from "react"
import { ErrorWithTitle } from "../utils/errors.js"

// A button next to Close, for a way out of the error
export interface ErrorAction {
  label: string
  onPress: () => void
}

export interface ErrorState {
  title: string
  content: string
  isOpen: boolean
  action?: ErrorAction
}

type ErrorModalProps = Partial<Omit<ModalProps, "children" | "isOpen" | "onClose">>

export function useErrorModal() {
  const [errorState, setErrorState] = useState<ErrorState>({ isOpen: false, content: "", title: "" })

  function showModal(title: string, content: string, action?: ErrorAction) {
    setErrorState({ title, content, isOpen: true, action })
  }

  async function handleFailedResp(defaultTitle: string, resp: Response) {
    const statusText = resp.statusText === "error" ? "Unknown error" : resp.statusText
    const errText = (await resp.text()) || statusText
    showModal(defaultTitle, errText)
  }

  function handleError(defaultTitle: string, error: Error) {
    console.error(error)
    if (error instanceof ErrorWithTitle) {
      showModal(error.title, error.message)
    } else {
      showModal(defaultTitle, error.message)
    }
  }

  const ErrorModal = ({ ...rest }: ErrorModalProps) => {
    const onClose = () => {
      setErrorState({ isOpen: false, content: "", title: "" })
    }
    return (
      <Modal isOpen={errorState.isOpen} onClose={onClose} {...rest}>
        <ModalContent>
          <ModalHeader className="flex flex-col gap-1">{errorState.title}</ModalHeader>
          <ModalBody>
            <p>{errorState.content}</p>
          </ModalBody>
          <ModalFooter>
            {errorState.action && (
              <Button
                variant="solid"
                color="primary"
                onPress={() => {
                  const action = errorState.action!
                  onClose()
                  action.onPress()
                }}
              >
                {errorState.action.label}
              </Button>
            )}
            <Button variant="solid" onPress={onClose}>
              Close
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    )
  }

  return { ErrorModal, showModal, errorState, handleError, handleFailedResp }
}

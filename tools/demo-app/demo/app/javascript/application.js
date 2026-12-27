import "@hotwired/turbo-rails"
import "controllers"

// Bloquer aussi un second envoi au clavier avant la réponse de Rails.
document.addEventListener("submit", (event) => {
  const form = event.target
  if (form.id !== "billet") return
  if (form.dataset.saving) {
    event.preventDefault()
    return
  }
  form.dataset.saving = "true"
  form.querySelector('[role="status"]').textContent = "Enregistrement en cours…"
}, true)

function keepDraft(event) {
  const form = event.target
  if (form.id !== "billet") return
  event.preventDefault()
  const alert = form.querySelector('[role="alert"]')
  alert.textContent = "Enregistrement non confirmé. Votre saisie est conservée. Vérifiez la liste des billets avant de réessayer."
  alert.scrollIntoView({ block: "nearest" })
}

document.addEventListener("turbo:before-fetch-response", (event) => {
  const response = event.detail.fetchResponse
  if (response.failed && response.statusCode !== 422) keepDraft(event)
})
document.addEventListener("turbo:fetch-request-error", keepDraft)
document.addEventListener("turbo:submit-end", ({ target: form }) => {
  if (form.id !== "billet") return
  delete form.dataset.saving
  form.querySelector('[role="status"]').textContent = ""
})

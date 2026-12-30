class RailsboxCiSessionsController < ApplicationController
  def new
    render inline: <<~ERB
      <%= form_with url: railsbox_ci_session_path, local: true, data: { turbo: false } do |form| %>
        <%= form.label :password, "Mot de passe de test" %>
        <%= form.password_field :password %>
        <%= form.submit "Connexion de test" %>
      <% end %>
    ERB
  end

  def create
    return head :unauthorized unless params[:password] == "railsbox-fixture"

    reset_session
    session[:railsbox_ci_signed_in] = true
    redirect_to railsbox_ci_session_path, status: :see_other
  end

  def show
    return head :unauthorized unless session[:railsbox_ci_signed_in]

    render plain: "Session Rails confirmée\nTimezone : #{cookies[:timezone] || 'absent'}"
  end
end

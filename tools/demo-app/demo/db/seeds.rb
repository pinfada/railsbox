[
  ["Bienvenue dans railsbox", "Créez un billet, modifiez son texte puis retrouvez-le dans la liste. Vous pouvez aussi ouvrir ce billet pour le modifier."],
  ["Un espace pour essayer", "Cette application Rails fonctionne dans votre navigateur. Vos modifications ne changent rien pour les autres visiteurs."],
  ["Une idée pour commencer", "Notez une adresse à découvrir ou une recette à tester. Pensez à copier le texte si vous souhaitez le garder."]
].reverse_each do |title, body|
  Post.find_or_create_by!(title: title) { |post| post.body = body }
end

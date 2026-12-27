class Post < ApplicationRecord
  validates :title, presence: { message: "Indiquez un titre." }
  validates :body, presence: { message: "Ajoutez du texte." }
end

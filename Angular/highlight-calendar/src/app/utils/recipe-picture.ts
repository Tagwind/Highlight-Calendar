/** What a recipe's picture is known by: the picture kept in the database, and its web address. */
interface WithPicture {
  image_id?: number | null;
  image_url: string | null;
}

/**
 * The address to show a recipe's picture from: the copy kept in the calendar's database when there is one (it is
 * backed up, and stays when the site takes its picture down), otherwise the picture's own web address.
 */
export function recipePicture(recipe: WithPicture | null | undefined): string | null {
  if (!recipe) return null;
  return recipe.image_id ? `/api/recipe-images/${recipe.image_id}` : recipe.image_url;
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recipeFromLink, recipeLinkIn } from '../web/js/recipes.js';

test('recipeLinkIn finds a recipe link, alone or in shared text', () => {
  assert.equal(recipeLinkIn('https://example.com/chicken-tacos/'), 'https://example.com/chicken-tacos/');
  assert.equal(recipeLinkIn('  http://example.com/a?b=1  '), 'http://example.com/a?b=1');
  assert.equal(recipeLinkIn('Try this one: https://example.com/soup.'), 'https://example.com/soup', 'trailing punctuation dropped');
  assert.equal(recipeLinkIn('(https://example.com/soup)'), 'https://example.com/soup');
  assert.equal(recipeLinkIn('www.example.com/pasta'), 'https://www.example.com/pasta', 'no scheme: https');
});

test('recipeLinkIn leaves ordinary searches alone', () => {
  assert.equal(recipeLinkIn('chicken tacos'), null);
  assert.equal(recipeLinkIn(''), null);
  assert.equal(recipeLinkIn(undefined), null);
  assert.equal(recipeLinkIn('something with http in it'), null);
  assert.equal(recipeLinkIn('http://localhost'), null, 'needs a real host');
});

const tacos = {
  url: 'https://example.com/tacos', name: 'Tacos', site: 'example.com', totalMinutes: 50,
  ingredients: ['1 lb chicken', '8 tortillas', '1 cup mushrooms'], instructions: ['Cook.', 'Serve.'],
};
const relayWith = (answer) => ({ recipe: async (url) => ({ ...answer, asked: url }) });

test('recipeFromLink makes a search result, noting filters it would have failed', async () => {
  const plain = await recipeFromLink({ relay: relayWith({ recipe: tacos }), url: tacos.url, criteria: {} });
  assert.equal(plain.recipe, tacos);
  assert.equal(plain.reason, 'From your link.');
  assert.equal(plain.link, true);

  const noted = await recipeFromLink({ relay: relayWith({ recipe: tacos }), url: tacos.url, criteria: { exclude: ['mushrooms'] } });
  assert.equal(noted.recipe, tacos, 'kept: you chose it');
  assert.equal(noted.reason, 'From your link. Heads up: contains mushrooms.');

  const slow = await recipeFromLink({ relay: relayWith({ recipe: tacos }), url: tacos.url, criteria: { maxMinutes: 30 } });
  assert.match(slow.reason, /takes 50 min/);
});

test('recipeFromLink says so when the page has no recipe', async () => {
  await assert.rejects(
    recipeFromLink({ relay: relayWith({ recipe: null, reason: 'no Recipe JSON-LD' }), url: 'https://example.com/blog' }),
    /No recipe found on that page \(no Recipe JSON-LD\)/,
  );
});

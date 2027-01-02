// Android measures a text a hair narrower than it draws it, and then the last letter or word vanishes ("Wor" for "Work").
// A hair space at the end leaves that room; spaces at the end of a line are never wrapped or seen.
const roomAtTheEnd = ({ types: t }) => ({
  visitor: {
    JSXElement(path) {
      const isText = (node) => t.isJSXElement(node) && node.openingElement.name.name === "Text";
      if (path.node.done || !isText(path.node) || path.node.openingElement.selfClosing || path.findParent((p) => isText(p.node))) return;
      path.node.done = true;
      path.node.children.push(t.jsxExpressionContainer(t.stringLiteral("\u200A")));
    },
  },
});

module.exports = function (api) {
  api.cache(true);
  return {
    presets: [
      ["babel-preset-expo", { jsxImportSource: "nativewind" }],
      "nativewind/babel",
    ],
    plugins: [roomAtTheEnd],
  };
};

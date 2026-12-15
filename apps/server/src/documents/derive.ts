import type * as Y from "yjs";
import { deriveCollection } from "./collections.js";
import { deriveBody } from "./derive-body.js";
import { deriveProps } from "./derive-props.js";
import { deriveTitle } from "./derive-title.js";

export interface Derived {
  readonly title: string;
  readonly body: string;
  readonly props: string;
  readonly schema: string | null;
  readonly views: string | null;
}

export function deriveDocument(doc: Y.Doc): Derived {
  const collection = deriveCollection(doc);
  return {
    title: deriveTitle(textOf(doc, "title")),
    body: deriveBody(textOf(doc, "body")),
    props: propsOf(doc),
    schema: collection.schema,
    views: collection.views,
  };
}

function textOf(doc: Y.Doc, name: string): string {
  if (!doc.share.has(name)) return "";
  return doc.getText(name).toJSON();
}

function propsOf(doc: Y.Doc): string {
  if (!doc.share.has("props")) return "{}";
  return deriveProps(doc.getMap("props"));
}

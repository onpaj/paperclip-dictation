// A Lexical rich-text editor like Paperclip's composer (MDXEditor is built on Lexical).
import { $createParagraphNode, $getRoot, createEditor } from 'lexical'
import { registerRichText } from '@lexical/rich-text'

const editor = createEditor({
  namespace: 'dictation-test',
  onError: (error) => {
    throw error
  },
})
editor.setRootElement(document.getElementById('rich'))
registerRichText(editor)
editor.update(() => {
  const root = $getRoot()
  if (root.isEmpty()) root.append($createParagraphNode())
})

/** The editor's own text, which is what Paperclip saves. */
window.__richText = () => editor.getEditorState().read(() => $getRoot().getTextContent())

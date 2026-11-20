/**
 * 把 Markdown 压成一行纯文本，给系统通知、前台横幅这类只有一两行的位置用。
 *
 * 这些位置不是阅读面：渲染列表、代码块、表格反而更乱，系统通知也不支持完整 Markdown。
 * 只保留可读文字，不追求保真；完整内容仍在会话页里。
 */
export function plainPreview(markdown: string, maxChars = 0): string {
  let text = (markdown ?? "").replace(/\r\n?/g, "\n");
  // 代码块整体替换，避免围栏和代码原样进一行预览
  text = text.replace(/```[\s\S]*?```/g, " [代码] ");
  // 图片留 alt；链接只留文字
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_match, alt: string) => alt.trim() || "[图片]");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // 行内代码去掉反引号，内容保留
  text = text.replace(/`([^`]+)`/g, "$1");
  text = text.replace(/<[^>]+>/g, " ");

  const lines = text.split("\n").map((raw) => {
    let line = raw.trim();
    if (/^\|.*\|$/.test(line)) return "[表格]";
    line = line.replace(/^#{1,6}\s+/, "");
    line = line.replace(/^[-*+]\s+/, "");
    line = line.replace(/^\d+\.\s+/, "");
    line = line.replace(/^>\s?/, "");
    line = line.replace(/^([-*_])\1{2,}$/, "");
    return line;
  });
  text = lines.join("\n");
  text = text.replace(/(?:\[表格\]\s*)+/g, "[表格] ");
  // 只去成对的强调符号；单个 _ / * 可能是标识符或命令，不碰
  text = text.replace(/(\*\*|__|~~)(.+?)\1/g, "$2");
  text = text.replace(/\\([\\`*{}\[\]()#+\-.!_>])/g, "$1");
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (maxChars > 0) {
    const chars = Array.from(text);
    if (chars.length > maxChars) return `${chars.slice(0, maxChars).join("").trimEnd()}…`;
  }
  return text;
}

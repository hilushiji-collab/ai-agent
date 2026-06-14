/** "思考中" 打字指示器：三个跳动小圆点 + 流光文案。用于流式首字到达前 / 重新生成时。 */
export function TypingIndicator({ label = "思考中" }: { label?: string }) {
  return (
    <span className="typing" aria-label={label}>
      <i />
      <i />
      <i />
      <span className="typing-text">{label}</span>
    </span>
  );
}

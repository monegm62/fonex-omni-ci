/**
 * Browser screen-capture helper for System Health (no extra dependency).
 * Rejects when capture is unavailable or cancelled; caller shows the reference error text.
 */
export async function capturePageScreenshot(): Promise<void> {
  const mediaDevices = navigator.mediaDevices as
    | (MediaDevices & {
        getDisplayMedia?: (constraints: DisplayMediaStreamOptions) => Promise<MediaStream>;
      })
    | undefined;
  if (!mediaDevices?.getDisplayMedia) {
    throw new Error('Screen capture is not available');
  }
  const stream = await mediaDevices.getDisplayMedia({ video: true });
  try {
    const video = document.createElement('video');
    video.srcObject = stream;
    await video.play();
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || window.innerWidth;
    canvas.height = video.videoHeight || window.innerHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Screenshot encoding failed');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'system-health-screenshot.png';
    link.click();
    URL.revokeObjectURL(url);
  } finally {
    stream.getTracks().forEach((track) => track.stop());
  }
}

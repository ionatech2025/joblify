/** The composer's form, as sendChatMessage receives it. */
export function messageForm(body: string, kind = 'TEXT', attachmentUrl = ''): FormData {
  const fd = new FormData();
  fd.set('body', body);
  fd.set('kind', kind);
  fd.set('attachmentUrl', attachmentUrl);
  return fd;
}

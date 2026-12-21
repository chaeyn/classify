#pragma once

#include <stddef.h>
#include <stdint.h>

// The bridge is C++ (macos-speech.mm) while the implementation is Swift with
// @_cdecl exports. Without extern "C" the C++ side calls mangled names such as
// __Z21maru_speech_supportedv that nothing defines, dynamic_lookup leaves them
// null, and the first call (isSupported) crashes the main process.
#ifdef __cplusplus
extern "C" {
#endif

typedef void (*MaruSpeechPartialCallback)(const char *text, void *context);
typedef void (*MaruSpeechCheckCallback)(int supported, void *context);
typedef void (*MaruSpeechStartCallback)(void *session, int reason, const char *error, void *context);
typedef void (*MaruSpeechFinishCallback)(const char *text, const char *error, void *context);

int maru_speech_supported(void);
void maru_speech_check_locale(const char *locale, MaruSpeechCheckCallback done, void *context);
void maru_speech_start(const char *locale, MaruSpeechPartialCallback partial, void *partial_context, MaruSpeechStartCallback done, void *done_context);
void maru_speech_push(void *session, const uint8_t *bytes, size_t length);
void maru_speech_finish(void *session, MaruSpeechFinishCallback done, void *done_context);
void maru_speech_cancel(void *session);
void maru_speech_release(void *session);

#ifdef __cplusplus
}
#endif

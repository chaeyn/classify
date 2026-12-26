#pragma once

#include <stddef.h>
#include <stdint.h>

// The bridge is C++ (macos-speech.mm) while the implementation is Swift with
// @_cdecl exports. Without extern "C" the C++ side calls mangled names such as
// __Z25classify_speech_supportedv that nothing defines, dynamic_lookup leaves them
// null, and the first call (isSupported) crashes the main process.
#ifdef __cplusplus
extern "C" {
#endif

typedef void (*ClassifySpeechPartialCallback)(const char *text, void *context);
typedef void (*ClassifySpeechCheckCallback)(int supported, void *context);
typedef void (*ClassifySpeechLocalesCallback)(const char *json, void *context);
typedef void (*ClassifySpeechStartCallback)(void *session, int reason, const char *error, void *context);
typedef void (*ClassifySpeechFinishCallback)(const char *text, const char *error, void *context);

int classify_speech_supported(void);
int classify_speech_real_module(void);
void classify_speech_check_locale(const char *locale, ClassifySpeechCheckCallback done, void *context);
void classify_speech_locales(ClassifySpeechLocalesCallback done, void *context);
void classify_speech_start(const char *locale, ClassifySpeechPartialCallback partial, void *partial_context, ClassifySpeechStartCallback done, void *done_context);
void classify_speech_push(void *session, const uint8_t *bytes, size_t length);
void classify_speech_finish(void *session, ClassifySpeechFinishCallback done, void *done_context);
void classify_speech_cancel(void *session);
void classify_speech_release(void *session);

#ifdef __cplusplus
}
#endif

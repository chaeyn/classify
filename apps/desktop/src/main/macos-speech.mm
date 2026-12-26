#import <Foundation/Foundation.h>
#include <node_api.h>
#include <atomic>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include "macos-speech.h"

namespace {

enum class PromiseKind { CheckLocale, Locales, Start, Finish };

struct AsyncResult {
  bool ok = false;
  std::string session;
  std::string text;
  std::string error;
  int reason = 0;
};

struct AsyncCall {
  napi_deferred deferred = nullptr;
  napi_threadsafe_function tsfn = nullptr;
  PromiseKind kind = PromiseKind::CheckLocale;
};

struct SessionEntry {
  std::string id;
  std::atomic<void *> handle{nullptr};
  std::mutex mutex;
  napi_threadsafe_function partialTsfn = nullptr;
};

struct StartContext {
  AsyncCall *call;
  std::shared_ptr<SessionEntry> entry;
};

struct FinishContext {
  AsyncCall *call;
  std::shared_ptr<SessionEntry> entry;
};

struct CheckContext {
  AsyncCall *call;
};

std::mutex gSessionMutex;
std::unordered_map<std::string, std::shared_ptr<SessionEntry>> gSessions;
std::atomic<int> gNextSession{0};

NSString *stringFrom(napi_env env, napi_value value) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) return nil;
  std::string buffer(length + 1, '\0');
  size_t written = 0;
  if (napi_get_value_string_utf8(env, value, &buffer[0], buffer.size(), &written) != napi_ok) {
    return nil;
  }
  return [NSString stringWithUTF8String:buffer.c_str()];
}

napi_value boolValue(napi_env env, bool value) {
  napi_value result;
  napi_get_boolean(env, value, &result);
  return result;
}

void setNamedBool(napi_env env, napi_value object, const char *name, bool value) {
  napi_set_named_property(env, object, name, boolValue(env, value));
}

void setNamedString(napi_env env, napi_value object, const char *name, const char *value) {
  napi_value string;
  napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &string);
  napi_set_named_property(env, object, name, string);
}

const char *reasonName(int reason) {
  switch (reason) {
    case 1:
      return "unsupported";
    case 2:
      return "locale";
    case 3:
      return "assets";
    default:
      return "failed";
  }
}

void asyncFinalize(napi_env, void *data, void *) { delete static_cast<AsyncCall *>(data); }

void callAsyncJs(napi_env env, napi_value, void *context, void *data) {
  auto *call = static_cast<AsyncCall *>(context);
  std::unique_ptr<AsyncResult> result(static_cast<AsyncResult *>(data));
  if (env == nullptr || call == nullptr || !result) return;
  napi_value value = nullptr;
  switch (call->kind) {
    case PromiseKind::CheckLocale:
      napi_get_boolean(env, result->ok, &value);
      break;
    case PromiseKind::Locales:
      napi_create_string_utf8(env, result->text.c_str(), NAPI_AUTO_LENGTH, &value);
      break;
    case PromiseKind::Start:
      napi_create_object(env, &value);
      if (result->ok) {
        setNamedBool(env, value, "ok", true);
        setNamedString(env, value, "session", result->session.c_str());
      } else {
        setNamedBool(env, value, "ok", false);
        setNamedString(env, value, "reason", reasonName(result->reason));
        setNamedString(env, value, "error", result->error.c_str());
      }
      break;
    case PromiseKind::Finish:
      napi_create_object(env, &value);
      if (result->ok) {
        setNamedBool(env, value, "ok", true);
        setNamedString(env, value, "text", result->text.c_str());
      } else {
        setNamedBool(env, value, "ok", false);
        setNamedString(env, value, "error", result->error.c_str());
      }
      break;
  }
  if (value != nullptr) napi_resolve_deferred(env, call->deferred, value);
}

AsyncCall *createPromise(napi_env env, PromiseKind kind, napi_value *promise) {
  auto *call = new AsyncCall();
  call->kind = kind;
  if (napi_create_promise(env, &call->deferred, promise) != napi_ok) {
    delete call;
    return nullptr;
  }
  napi_value name;
  napi_create_string_utf8(env, "classifySpeech", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, nullptr, nullptr, name, 0, 1, call, asyncFinalize, call,
                                      callAsyncJs, &call->tsfn) != napi_ok) {
    delete call;
    return nullptr;
  }
  napi_unref_threadsafe_function(env, call->tsfn);
  return call;
}

void complete(AsyncCall *call, AsyncResult *result) {
  if (call == nullptr) {
    delete result;
    return;
  }
  if (napi_call_threadsafe_function(call->tsfn, result, napi_tsfn_nonblocking) != napi_ok) {
    delete result;
  }
  napi_release_threadsafe_function(call->tsfn, napi_tsfn_release);
}

void callPartialJs(napi_env env, napi_value callback, void *, void *data) {
  std::unique_ptr<std::string> text(static_cast<std::string *>(data));
  if (env == nullptr || callback == nullptr || !text) return;
  napi_value argument;
  napi_create_string_utf8(env, text->c_str(), text->size(), &argument);
  napi_value receiver;
  napi_get_undefined(env, &receiver);
  if (napi_call_function(env, receiver, callback, 1, &argument, nullptr) != napi_ok) {
    napi_value exception;
    napi_get_and_clear_last_exception(env, &exception);
  }
}

void speechPartial(const char *text, void *context) {
  auto *entry = static_cast<SessionEntry *>(context);
  if (entry == nullptr || text == nullptr) return;
  std::lock_guard<std::mutex> lock(entry->mutex);
  if (entry->partialTsfn == nullptr) return;
  auto *copy = new std::string(text);
  if (napi_call_threadsafe_function(entry->partialTsfn, copy, napi_tsfn_nonblocking) != napi_ok) {
    delete copy;
  }
}

void releasePartial(SessionEntry *entry) {
  napi_threadsafe_function tsfn = nullptr;
  {
    std::lock_guard<std::mutex> lock(entry->mutex);
    tsfn = entry->partialTsfn;
    entry->partialTsfn = nullptr;
  }
  if (tsfn != nullptr) napi_release_threadsafe_function(tsfn, napi_tsfn_release);
}

std::shared_ptr<SessionEntry> lookupSession(const std::string &id) {
  std::lock_guard<std::mutex> lock(gSessionMutex);
  auto it = gSessions.find(id);
  return it == gSessions.end() ? nullptr : it->second;
}

std::shared_ptr<SessionEntry> takeSession(const std::string &id) {
  std::lock_guard<std::mutex> lock(gSessionMutex);
  auto it = gSessions.find(id);
  if (it == gSessions.end()) return nullptr;
  auto entry = it->second;
  gSessions.erase(it);
  return entry;
}

void forgetSession(const std::shared_ptr<SessionEntry> &entry) {
  std::lock_guard<std::mutex> lock(gSessionMutex);
  auto it = gSessions.find(entry->id);
  if (it != gSessions.end() && it->second == entry) gSessions.erase(it);
}

void speechStarted(void *session, int reason, const char *error, void *context) {
  std::unique_ptr<StartContext> ctx(static_cast<StartContext *>(context));
  auto *result = new AsyncResult();
  if (reason == 0 && session != nullptr) {
    ctx->entry->handle.store(session);
    result->ok = true;
    result->session = ctx->entry->id;
  } else {
    forgetSession(ctx->entry);
    releasePartial(ctx->entry.get());
    result->ok = false;
    result->reason = reason;
    result->error = error != nullptr ? error : "Speech recognition failed.";
  }
  complete(ctx->call, result);
}

void speechFinished(const char *text, const char *error, void *context) {
  std::unique_ptr<FinishContext> ctx(static_cast<FinishContext *>(context));
  forgetSession(ctx->entry);
  void *handle = ctx->entry->handle.exchange(nullptr);
  if (handle != nullptr) classify_speech_release(handle);
  releasePartial(ctx->entry.get());
  auto *result = new AsyncResult();
  if (error != nullptr) {
    result->ok = false;
    result->error = error;
  } else {
    result->ok = true;
    result->text = text != nullptr ? text : "";
  }
  complete(ctx->call, result);
}

void speechChecked(int supported, void *context) {
  std::unique_ptr<CheckContext> ctx(static_cast<CheckContext *>(context));
  auto *result = new AsyncResult();
  result->ok = supported != 0;
  complete(ctx->call, result);
}

void speechLocalesDone(const char *json, void *context) {
  std::unique_ptr<CheckContext> ctx(static_cast<CheckContext *>(context));
  auto *result = new AsyncResult();
  result->ok = true;
  result->text = json != nullptr ? json : "[]";
  complete(ctx->call, result);
}

napi_value isSupported(napi_env env, napi_callback_info) {
  return boolValue(env, classify_speech_supported() != 0);
}

napi_value buildKind(napi_env env, napi_callback_info) {
  const char *kind = classify_speech_real_module() != 0 ? "real" : "stub";
  napi_value value;
  napi_create_string_utf8(env, kind, NAPI_AUTO_LENGTH, &value);
  return value;
}

napi_value localeSupported(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argument;
  if (napi_get_cb_info(env, info, &argc, &argument, nullptr, nullptr) != napi_ok || argc != 1) {
    napi_throw_type_error(env, nullptr, "Expected a locale");
    return nullptr;
  }
  NSString *locale = stringFrom(env, argument);
  if (locale == nil) {
    napi_throw_type_error(env, nullptr, "Expected a locale");
    return nullptr;
  }
  napi_value promise = nullptr;
  AsyncCall *call = createPromise(env, PromiseKind::CheckLocale, &promise);
  if (call == nullptr) return nullptr;
  auto *ctx = new CheckContext{call};
  classify_speech_check_locale(locale.UTF8String, speechChecked, ctx);
  return promise;
}

napi_value locales(napi_env env, napi_callback_info) {
  napi_value promise = nullptr;
  AsyncCall *call = createPromise(env, PromiseKind::Locales, &promise);
  if (call == nullptr) return nullptr;
  auto *ctx = new CheckContext{call};
  classify_speech_locales(speechLocalesDone, ctx);
  return promise;
}

napi_value start(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2) {
    napi_throw_type_error(env, nullptr, "Expected a locale and a partial callback");
    return nullptr;
  }
  NSString *locale = stringFrom(env, args[0]);
  napi_valuetype callbackType;
  if (locale == nil || napi_typeof(env, args[1], &callbackType) != napi_ok ||
      callbackType != napi_function) {
    napi_throw_type_error(env, nullptr, "Expected a locale and a partial callback");
    return nullptr;
  }
  napi_value promise = nullptr;
  AsyncCall *call = createPromise(env, PromiseKind::Start, &promise);
  if (call == nullptr) return nullptr;
  auto entry = std::make_shared<SessionEntry>();
  entry->id = "native-" + std::to_string(++gNextSession);
  napi_value name;
  napi_create_string_utf8(env, "classifySpeechPartial", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, args[1], nullptr, name, 0, 1, nullptr, nullptr, nullptr,
                                      callPartialJs, &entry->partialTsfn) != napi_ok) {
    auto *result = new AsyncResult();
    result->ok = false;
    result->reason = 4;
    result->error = "Could not create the speech callback.";
    complete(call, result);
    return promise;
  }
  napi_unref_threadsafe_function(env, entry->partialTsfn);
  {
    std::lock_guard<std::mutex> lock(gSessionMutex);
    gSessions.emplace(entry->id, entry);
  }
  auto *ctx = new StartContext{call, entry};
  classify_speech_start(locale.UTF8String, speechPartial, entry.get(), speechStarted, ctx);
  return promise;
}

napi_value push(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2) {
    napi_throw_type_error(env, nullptr, "Expected a session and audio");
    return nullptr;
  }
  NSString *session = stringFrom(env, args[0]);
  if (session == nil) {
    napi_throw_type_error(env, nullptr, "Expected a session and audio");
    return nullptr;
  }
  const uint8_t *bytes = nullptr;
  size_t length = 0;
  bool isBuffer = false;
  if (napi_is_buffer(env, args[1], &isBuffer) == napi_ok && isBuffer) {
    void *data = nullptr;
    if (napi_get_buffer_info(env, args[1], &data, &length) != napi_ok) {
      napi_throw_type_error(env, nullptr, "Expected audio bytes");
      return nullptr;
    }
    bytes = static_cast<const uint8_t *>(data);
  } else {
    bool isTypedArray = false;
    if (napi_is_typedarray(env, args[1], &isTypedArray) != napi_ok || !isTypedArray) {
      napi_throw_type_error(env, nullptr, "Expected audio bytes");
      return nullptr;
    }
    napi_typedarray_type type;
    size_t typedLength = 0;
    void *data = nullptr;
    napi_value arrayBuffer;
    size_t offset = 0;
    if (napi_get_typedarray_info(env, args[1], &type, &typedLength, &data, &arrayBuffer,
                                 &offset) != napi_ok ||
        type != napi_uint8_array) {
      napi_throw_type_error(env, nullptr, "Expected audio bytes");
      return nullptr;
    }
    bytes = static_cast<const uint8_t *>(data);
    length = typedLength;
  }
  auto entry = lookupSession(std::string(session.UTF8String));
  void *handle = entry ? entry->handle.load() : nullptr;
  if (handle == nullptr) {
    napi_throw_error(env, nullptr, "No such speech session");
    return nullptr;
  }
  classify_speech_push(handle, bytes, length);
  return nullptr;
}

napi_value finish(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argument;
  if (napi_get_cb_info(env, info, &argc, &argument, nullptr, nullptr) != napi_ok || argc != 1) {
    napi_throw_type_error(env, nullptr, "Expected a session");
    return nullptr;
  }
  NSString *session = stringFrom(env, argument);
  if (session == nil) {
    napi_throw_type_error(env, nullptr, "Expected a session");
    return nullptr;
  }
  napi_value promise = nullptr;
  AsyncCall *call = createPromise(env, PromiseKind::Finish, &promise);
  if (call == nullptr) return nullptr;
  auto entry = lookupSession(std::string(session.UTF8String));
  void *handle = entry ? entry->handle.load() : nullptr;
  if (handle == nullptr) {
    auto *result = new AsyncResult();
    result->ok = false;
    result->error = "No such speech session.";
    complete(call, result);
    return promise;
  }
  auto *ctx = new FinishContext{call, entry};
  classify_speech_finish(handle, speechFinished, ctx);
  return promise;
}

napi_value cancel(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argument;
  if (napi_get_cb_info(env, info, &argc, &argument, nullptr, nullptr) != napi_ok || argc != 1) {
    return nullptr;
  }
  NSString *session = stringFrom(env, argument);
  if (session == nil) return nullptr;
  auto entry = takeSession(std::string(session.UTF8String));
  if (entry) {
    void *handle = entry->handle.exchange(nullptr);
    if (handle != nullptr) classify_speech_cancel(handle);
    releasePartial(entry.get());
  }
  return nullptr;
}

napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
      {"isSupported", nullptr, isSupported, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"buildKind", nullptr, buildKind, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"localeSupported", nullptr, localeSupported, nullptr, nullptr, nullptr, napi_default,
       nullptr},
      {"locales", nullptr, locales, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"start", nullptr, start, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"push", nullptr, push, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"finish", nullptr, finish, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"cancel", nullptr, cancel, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}

}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)

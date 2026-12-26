#include <node_api.h>

namespace {

napi_value boolValue(napi_env env, bool value) {
  napi_value result;
  napi_get_boolean(env, value, &result);
  return result;
}

napi_value objectWith(napi_env env, bool ok, const char *key, const char *value) {
  napi_value object;
  napi_create_object(env, &object);
  napi_set_named_property(env, object, "ok", boolValue(env, ok));
  napi_value text;
  napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &text);
  napi_set_named_property(env, object, key, text);
  return object;
}

napi_value startFailure(napi_env env) {
  napi_value object = objectWith(env, false, "error", "Speech recognition requires macOS 26 or later.");
  napi_value reason;
  napi_create_string_utf8(env, "unsupported", NAPI_AUTO_LENGTH, &reason);
  napi_set_named_property(env, object, "reason", reason);
  return object;
}

napi_value resolved(napi_env env, napi_value value) {
  napi_deferred deferred;
  napi_value promise;
  napi_create_promise(env, &deferred, &promise);
  napi_resolve_deferred(env, deferred, value);
  return promise;
}

napi_value isSupported(napi_env env, napi_callback_info) {
  return boolValue(env, false);
}

napi_value buildKind(napi_env env, napi_callback_info) {
  napi_value text;
  napi_create_string_utf8(env, "stub", NAPI_AUTO_LENGTH, &text);
  return text;
}

napi_value localeSupported(napi_env env, napi_callback_info) {
  return resolved(env, boolValue(env, false));
}

napi_value locales(napi_env env, napi_callback_info) {
  napi_value text;
  napi_create_string_utf8(env, "[]", NAPI_AUTO_LENGTH, &text);
  return resolved(env, text);
}

napi_value start(napi_env env, napi_callback_info) { return resolved(env, startFailure(env)); }

napi_value push(napi_env, napi_callback_info) { return nullptr; }

napi_value finish(napi_env env, napi_callback_info) {
  return resolved(
      env, objectWith(env, false, "error", "Speech recognition requires macOS 26 or later."));
}

napi_value cancel(napi_env, napi_callback_info) { return nullptr; }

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

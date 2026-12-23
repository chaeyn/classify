#import <Foundation/Foundation.h>
#import <Intents/Intents.h>
#import <Security/Security.h>
#import <Security/SecTask.h>
#import <UserNotifications/UserNotifications.h>
#include <node_api.h>
#include <memory>
#include <string>

namespace {

napi_threadsafe_function gClickHandler = nullptr;

struct ClickCall {
  std::string id;
};

void callClick(napi_env env, napi_value callback, void *, void *data) {
  std::unique_ptr<ClickCall> call(static_cast<ClickCall *>(data));
  if (env == nullptr || callback == nullptr) return;
  napi_value id;
  if (napi_create_string_utf8(env, call->id.c_str(), call->id.size(), &id) != napi_ok) return;
  napi_value recv;
  if (napi_get_undefined(env, &recv) != napi_ok) return;
  napi_call_function(env, recv, callback, 1, &id, nullptr);
}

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

bool boolFrom(napi_env env, napi_value value) {
  bool result = false;
  napi_get_value_bool(env, value, &result);
  return result;
}

napi_value boolValue(napi_env env, bool value) {
  napi_value result;
  napi_get_boolean(env, value, &result);
  return result;
}

bool getNamed(napi_env env, napi_value object, const char *name, napi_value *out) {
  bool has = false;
  return napi_has_named_property(env, object, name, &has) == napi_ok && has &&
         napi_get_named_property(env, object, name, out) == napi_ok;
}

NSString *stringProperty(napi_env env, napi_value object, const char *name) {
  napi_value value;
  if (!getNamed(env, object, name, &value)) return nil;
  return stringFrom(env, value);
}

bool boolProperty(napi_env env, napi_value object, const char *name) {
  napi_value value;
  if (!getNamed(env, object, name, &value)) return false;
  return boolFrom(env, value);
}

bool supported() {
  if (@available(macOS 11.0, *)) {
    return NSClassFromString(@"UNUserNotificationCenter") != nil;
  }
  return false;
}

bool hasEntitlement() {
  SecTaskRef task = SecTaskCreateFromSelf(kCFAllocatorDefault);
  if (task == nullptr) return false;
  CFTypeRef value = SecTaskCopyValueForEntitlement(
      task, CFSTR("com.apple.developer.usernotifications.communication"), nullptr);
  const bool granted = value != nullptr && CFGetTypeID(value) == CFBooleanGetTypeID() &&
                       CFBooleanGetValue(static_cast<CFBooleanRef>(value));
  if (value != nullptr) CFRelease(value);
  CFRelease(task);
  return granted;
}

}

@interface ClassifyCommunicationNotifications : NSObject <UNUserNotificationCenterDelegate>
@end

@implementation ClassifyCommunicationNotifications

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
    didReceiveNotificationResponse:(UNNotificationResponse *)response
             withCompletionHandler:(void (^)(void))completionHandler {
  if (gClickHandler != nullptr) {
    auto *call = new ClickCall{response.notification.request.identifier.UTF8String ?: ""};
    if (napi_call_threadsafe_function(gClickHandler, call, napi_tsfn_nonblocking) != napi_ok) {
      delete call;
    }
  }
  completionHandler();
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:
             (void (^)(UNNotificationPresentationOptions))completionHandler {
  if (@available(macOS 11.0, *)) {
    completionHandler(UNNotificationPresentationOptionBanner |
                      UNNotificationPresentationOptionList |
                      UNNotificationPresentationOptionSound);
  } else {
    completionHandler(UNNotificationPresentationOptionAlert |
                      UNNotificationPresentationOptionSound);
  }
}

@end

namespace {

ClassifyCommunicationNotifications *gDelegate = nil;

void ensureDelegate() {
  if (gDelegate == nil) {
    gDelegate = [ClassifyCommunicationNotifications new];
    [UNUserNotificationCenter currentNotificationCenter].delegate = gDelegate;
  }
}

napi_value isSupported(napi_env env, napi_callback_info) {
  return boolValue(env, supported());
}

napi_value hasCommunicationEntitlement(napi_env env, napi_callback_info) {
  return boolValue(env, hasEntitlement());
}

napi_value setClickHandler(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value callback;
  if (napi_get_cb_info(env, info, &argc, &callback, nullptr, nullptr) != napi_ok || argc != 1) {
    napi_throw_type_error(env, nullptr, "Expected a click callback");
    return nullptr;
  }
  napi_valuetype type;
  if (napi_typeof(env, callback, &type) != napi_ok || type != napi_function) {
    napi_throw_type_error(env, nullptr, "Expected a click callback");
    return nullptr;
  }
  if (gClickHandler != nullptr) {
    napi_release_threadsafe_function(gClickHandler, napi_tsfn_release);
    gClickHandler = nullptr;
  }
  napi_value name;
  napi_create_string_utf8(env, "classifyCommunicationNotificationClick", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, callback, nullptr, name, 0, 1, nullptr, nullptr, nullptr,
                                      callClick, &gClickHandler) != napi_ok) {
    napi_throw_error(env, nullptr, "Could not create the click handler");
    return nullptr;
  }
  napi_unref_threadsafe_function(env, gClickHandler);
  return nullptr;
}

napi_value post(napi_env env, napi_callback_info info) {
  if (!supported()) return boolValue(env, false);
  size_t argc = 1;
  napi_value payload;
  if (napi_get_cb_info(env, info, &argc, &payload, nullptr, nullptr) != napi_ok || argc != 1) {
    napi_throw_type_error(env, nullptr, "Expected a notification payload");
    return nullptr;
  }
  NSString *identifier = stringProperty(env, payload, "id");
  NSString *title = stringProperty(env, payload, "title");
  NSString *body = stringProperty(env, payload, "body");
  NSString *threadId = stringProperty(env, payload, "threadId");
  NSString *senderName = stringProperty(env, payload, "senderName");
  NSString *avatarPath = stringProperty(env, payload, "avatarPath");
  const bool silent = boolProperty(env, payload, "silent");
  if (identifier == nil || title == nil || body == nil || threadId == nil || senderName == nil) {
    napi_throw_type_error(env, nullptr, "Invalid notification payload");
    return nullptr;
  }

  @try {
    ensureDelegate();
    UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
    static bool requestedAuthorization = false;
    if (!requestedAuthorization) {
      requestedAuthorization = true;
      [center requestAuthorizationWithOptions:(UNAuthorizationOptionAlert |
                                               UNAuthorizationOptionSound)
                            completionHandler:^(BOOL, NSError *) {}];
    }

    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = title;
    content.body = body;
    content.threadIdentifier = threadId;
    content.sound = silent ? nil : [UNNotificationSound defaultSound];

    UNNotificationContent *updated = nil;
    @try {
      INPersonHandle *handle = [[INPersonHandle alloc] initWithValue:senderName
                                                                type:INPersonHandleTypeUnknown];
      INImage *image =
          avatarPath.length > 0 ? [INImage imageWithURL:[NSURL fileURLWithPath:avatarPath]] : nil;
      INPerson *sender = [[INPerson alloc] initWithPersonHandle:handle
                                                  nameComponents:nil
                                                     displayName:senderName
                                                           image:image
                                                contactIdentifier:nil
                                                  customIdentifier:senderName];
      INSendMessageIntent *intent = [[INSendMessageIntent alloc]
          initWithRecipients:nil
          outgoingMessageType:INOutgoingMessageTypeOutgoingMessageText
                     content:body
           speakableGroupName:nil
        conversationIdentifier:threadId
                   serviceName:nil
                       sender:sender
                   attachments:nil];
      INInteraction *interaction = [[INInteraction alloc] initWithIntent:intent response:nil];
      interaction.direction = INInteractionDirectionIncoming;
      [interaction donateInteractionWithCompletion:^(NSError *) {}];
      NSError *error = nil;
      updated = [content contentByUpdatingWithProvider:intent error:&error];
      if (error != nil) updated = nil;
    } @catch (NSException *) {
      updated = nil;
    }
    if (updated == nil) return boolValue(env, false);

    UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:identifier
                                                                           content:updated
                                                                           trigger:nil];
    [center addNotificationRequest:request
            withCompletionHandler:^(NSError *error) {
              if (error != nil) {
                NSLog(@"Classify communication notification failed: %@", error);
              }
            }];
    return boolValue(env, true);
  } @catch (NSException *) {
    return boolValue(env, false);
  }
}

napi_value remove(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value value;
  if (napi_get_cb_info(env, info, &argc, &value, nullptr, nullptr) != napi_ok || argc != 1) {
    return nullptr;
  }
  NSString *identifier = stringFrom(env, value);
  if (identifier != nil) {
    @try {
      [[UNUserNotificationCenter currentNotificationCenter]
          removeDeliveredNotificationsWithIdentifiers:@[ identifier ]];
    } @catch (NSException *) {
    }
  }
  return nullptr;
}

napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
      {"isSupported", nullptr, isSupported, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"hasEntitlement", nullptr, hasCommunicationEntitlement, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"setClickHandler", nullptr, setClickHandler, nullptr, nullptr, nullptr, napi_default,
       nullptr},
      {"post", nullptr, post, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"remove", nullptr, remove, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}

}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
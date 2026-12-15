# JNA looks up its own classes and the callback/structure classes by reflection.
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-dontwarn java.awt.**
# The UniFFI bindings register their native methods through JNA by name.
-keep class uniffi.expo_tantivy.** { *; }

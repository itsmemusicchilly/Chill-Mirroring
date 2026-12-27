plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.chill.mirroring"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.chill.mirroring"
        minSdk = 29
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"
    }

    buildTypes {
        release {
            // The debug build has test shortcuts other apps could use. Signed with this computer's own debug key,
            // so an update must be built on the same computer.
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
    }

    // android.util.Log does nothing in unit tests instead of throwing.
    testOptions.unitTests.isReturnDefaultValues = true

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("io.github.webrtc-sdk:android:150.7871.10")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    testImplementation("junit:junit:4.13.2")
    // The Android stub of org.json does nothing in unit tests.
    testImplementation("org.json:json:20240303")
}

plugins {
  alias(libs.plugins.android.application)
}

android {
  namespace = "dev.workers.theskeletondoctorai.jangamavaani"
  compileSdk = 36
  defaultConfig {
    applicationId = "dev.workers.theskeletondoctorai.jangamavaani"
    minSdk = 26
    targetSdk = 35
    versionCode = 1
    versionName = "1.0.0"
  }

  signingConfigs {
    create("release") {
      val ks = file("jangamavaani-release.jks")
      if (ks.exists()) {
        storeFile = ks
        storePassword = System.getenv("JV_KS_PASS") ?: "jangamavaani2026"
        keyAlias = "jangamavaani"
        keyPassword = System.getenv("JV_KS_PASS") ?: "jangamavaani2026"
      }
    }
  }

  buildTypes {
    release {
      isMinifyEnabled = true
      isShrinkResources = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
      val rel = signingConfigs.findByName("release")
      if (rel?.storeFile?.exists() == true) {
        signingConfig = rel
      }
    }
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
  buildFeatures {
    aidl = false
    buildConfig = false
    shaders = false
  }

  packaging {
    resources {
      excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
  }
}

kotlin {
  jvmToolchain(17)
}

dependencies {
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.activity.compose)
  testImplementation(libs.junit)
}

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
      // Keep release credentials outside the project. Unsigned builds need no secrets.
      val path = System.getenv("JV_KS_PATH")
      if (!path.isNullOrBlank()) {
        storeFile = file(path)
        require(storeFile!!.isFile) { "JV_KS_PATH does not point to a keystore" }
        storePassword = requireNotNull(System.getenv("JV_KS_PASS"))
        keyAlias = requireNotNull(System.getenv("JV_KEY_ALIAS"))
        keyPassword = System.getenv("JV_KEY_PASS") ?: storePassword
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
